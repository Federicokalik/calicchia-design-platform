/**
 * Estrae l'XML da una fattura firmata (.xml.p7m, CAdES-BES): la busta è un
 * CMS SignedData con il contenuto incapsulato (eContent). Il contenuto può
 * essere un OCTET STRING semplice o "costruito" a pezzi (BER a lunghezza
 * indefinita): i pezzi si concatenano. Accetta la busta in binario o in
 * base64 (anche con intestazioni PEM).
 *
 * Non verifica la firma: il documento arriva dallo SDI, che l'ha già
 * verificata. Serve solo a leggerne i dati.
 */

interface Node {
  tag: number;
  constructed: boolean;
  /** Inizio e fine del contenuto (per lunghezza indefinita: fino agli 00 00 esclusi). */
  start: number;
  end: number;
  /** Fine del nodo (dopo gli 00 00 di chiusura). */
  next: number;
}

function readNode(buf: Buffer, pos: number): Node {
  if (pos + 2 > buf.length) throw new Error('ASN.1 troncato');
  const first = buf[pos];
  let p = pos + 1;
  let tag = first & 0x1f;
  if (tag === 0x1f) {
    tag = 0;
    let b: number;
    do {
      b = buf[p++];
      tag = (tag << 7) | (b & 0x7f);
    } while (b & 0x80);
  }
  const tagFull = (first & 0xe0) << 24 | tag;
  const constructed = (first & 0x20) !== 0;
  const lenByte = buf[p++];
  if (lenByte === 0x80) {
    // Lunghezza indefinita: figli fino a 00 00.
    const start = p;
    let q = p;
    while (q + 1 < buf.length && !(buf[q] === 0 && buf[q + 1] === 0)) q = readNode(buf, q).next;
    return { tag: tagFull, constructed, start, end: q, next: q + 2 };
  }
  let len = lenByte;
  if (lenByte & 0x80) {
    const n = lenByte & 0x7f;
    if (n > 4) throw new Error('ASN.1: lunghezza non supportata');
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + buf[p++];
  }
  if (p + len > buf.length) throw new Error('ASN.1 troncato');
  return { tag: tagFull, constructed, start: p, end: p + len, next: p + len };
}

function children(buf: Buffer, node: Node): Node[] {
  const out: Node[] = [];
  let p = node.start;
  while (p < node.end) {
    const child = readNode(buf, p);
    out.push(child);
    p = child.next;
  }
  return out;
}

const UNIVERSAL = 0;
const CONTEXT = 0x80 << 24;
const isUniversal = (n: Node, t: number) => (n.tag & (0xc0 << 24)) === UNIVERSAL && (n.tag & 0x1fffff) === t;
const isContext = (n: Node, t: number) => (n.tag & (0xc0 << 24)) === CONTEXT && (n.tag & 0x1fffff) === t;

/** Contenuto di un OCTET STRING, anche costruito a pezzi. */
function octets(buf: Buffer, node: Node): Buffer {
  if (!node.constructed) return buf.subarray(node.start, node.end);
  return Buffer.concat(children(buf, node).map((c) => octets(buf, c)));
}

/** Busta in binario da base64/PEM, se il file è testuale. */
function toDer(input: Buffer): Buffer {
  if (input[0] === 0x30) return input;
  const text = input.toString('latin1').replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  if (/^[A-Za-z0-9+/=]+$/.test(text)) {
    const decoded = Buffer.from(text, 'base64');
    if (decoded[0] === 0x30) return decoded;
  }
  throw new Error('Busta .p7m non riconosciuta');
}

export function extractP7mContent(input: Buffer): Buffer {
  const der = toDer(input);
  // ContentInfo ::= SEQUENCE { contentType OID, [0] EXPLICIT SignedData }
  const contentInfo = readNode(der, 0);
  const [, explicit] = children(der, contentInfo);
  if (!explicit || !isContext(explicit, 0)) throw new Error('p7m: SignedData mancante');
  const signedData = children(der, explicit)[0];
  // SignedData ::= SEQUENCE { version, digestAlgorithms SET, encapContentInfo SEQUENCE, ... }
  const encap = children(der, signedData).find((n, i) => i >= 2 && isUniversal(n, 0x10));
  if (!encap) throw new Error('p7m: contenuto incapsulato mancante');
  const [, eContentWrapper] = children(der, encap);
  if (!eContentWrapper || !isContext(eContentWrapper, 0)) throw new Error('p7m: contenuto staccato (firma detached) non supportato');
  const eContent = children(der, eContentWrapper)[0];
  if (!eContent) throw new Error('p7m: contenuto vuoto');
  return octets(der, eContent);
}

/** XML di una fattura: in chiaro o dentro una busta .p7m (binaria o base64). */
export function fatturaXmlFrom(input: Buffer | string, fileName?: string | null): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  const head = buf.subarray(0, 64).toString('utf8').replace(/^﻿/, '').trimStart();
  const isP7m = /\.p7m$/i.test(fileName ?? '') || !head.startsWith('<');
  const xmlBuf = isP7m ? extractP7mContent(buf) : buf;
  // Alcuni file hanno il contenuto a sua volta in base64.
  let text = xmlBuf.toString('utf8').replace(/^﻿/, '');
  if (!text.trimStart().startsWith('<') && /^[A-Za-z0-9+/=\s]+$/.test(text)) {
    text = Buffer.from(text.replace(/\s+/g, ''), 'base64').toString('utf8').replace(/^﻿/, '');
  }
  if (!text.trimStart().startsWith('<')) throw new Error('Contenuto non XML');
  return text;
}
