import tailwindcssAnimate from 'tailwindcss-animate';

/**
 * I valori vivono in src/index.css (token del brand Calicchia Design tradotti
 * nei nomi shadcn). Qui solo il collegamento token → utility.
 */
const status = (name) => ({
  DEFAULT: `hsl(var(--status-${name}))`,
  soft: `hsl(var(--status-${name}-soft))`,
  foreground: `hsl(var(--status-${name}-foreground))`,
});

/** @type {import('tailwindcss').Config} */
export default {
  darkMode: ['class'],
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    container: {
      center: true,
      padding: '2rem',
      screens: {
        '2xl': '1400px',
      },
    },
    extend: {
      fontFamily: {
        // Funnel Sans per testo e UI, Funnel Display per titoli e cifre grandi
        // (font-display). Stessi stack di apps/sito-v3/src/styles/tokens.css.
        sans: ['var(--font-sans)'],
        display: ['var(--font-display)'],
        mono: ['var(--font-mono)'],
      },
      colors: {
        border: {
          DEFAULT: 'hsl(var(--border))',
          strong: 'hsl(var(--border-strong))',
        },
        input: 'hsl(var(--input))',
        ring: 'hsl(var(--ring))',
        background: 'hsl(var(--background))',
        foreground: 'hsl(var(--foreground))',
        primary: {
          DEFAULT: 'hsl(var(--primary))',
          foreground: 'hsl(var(--primary-foreground))',
        },
        secondary: {
          DEFAULT: 'hsl(var(--secondary))',
          foreground: 'hsl(var(--secondary-foreground))',
        },
        destructive: {
          DEFAULT: 'hsl(var(--destructive))',
          foreground: 'hsl(var(--destructive-foreground))',
        },
        muted: {
          DEFAULT: 'hsl(var(--muted))',
          foreground: 'hsl(var(--muted-foreground))',
        },
        accent: {
          DEFAULT: 'hsl(var(--accent))',
          foreground: 'hsl(var(--accent-foreground))',
        },
        popover: {
          DEFAULT: 'hsl(var(--popover))',
          foreground: 'hsl(var(--popover-foreground))',
        },
        card: {
          DEFAULT: 'hsl(var(--card))',
          foreground: 'hsl(var(--card-foreground))',
        },
        status: {
          success: status('success'),
          warning: status('warning'),
          danger: status('danger'),
          info: status('info'),
          neutral: status('neutral'),
        },
        chart: {
          1: 'hsl(var(--chart-1))',
          2: 'hsl(var(--chart-2))',
          3: 'hsl(var(--chart-3))',
          4: 'hsl(var(--chart-4))',
          5: 'hsl(var(--chart-5))',
        },
      },
      textColor: {
        // L'arancio come testo su fondo chiaro è 2,6:1 (sotto AA). Come nel
        // sito (--color-link = ink), `text-primary` resta inchiostro; l'accento
        // vive su fondi, bordi e tick (`bg-primary`, `border-primary`).
        primary: {
          DEFAULT: 'hsl(var(--primary-text))',
          foreground: 'hsl(var(--primary-foreground))',
        },
      },
      borderRadius: {
        // Scala del portale clienti: sm 2 · md 4 · lg 6 · xl 8px.
        // 2xl e 3xl si fermano a 8px: niente card arrotondate (Swiss restraint).
        '3xl': 'calc(var(--radius) + 2px)',
        '2xl': 'calc(var(--radius) + 2px)',
        xl: 'calc(var(--radius) + 2px)',
        lg: 'var(--radius)',
        md: 'calc(var(--radius) - 2px)',
        sm: 'calc(var(--radius) - 4px)',
      },
      boxShadow: {
        // Niente ombre diffuse sulle superfici: le card si separano con la
        // hairline. `shadow-elevated` (= --color-shadow-elevated del sito) è
        // per menu, popover, dialog e toast.
        sm: 'none',
        DEFAULT: 'none',
        elevated: 'var(--shadow-elevated)',
      },
      transitionTimingFunction: {
        'out-quint': 'var(--ease-out-quint)',
        'expo-out': 'var(--ease-expo-out)',
      },
      keyframes: {
        'accordion-down': {
          from: { height: '0' },
          to: { height: 'var(--radix-accordion-content-height)' },
        },
        'accordion-up': {
          from: { height: 'var(--radix-accordion-content-height)' },
          to: { height: '0' },
        },
      },
      animation: {
        'accordion-down': 'accordion-down 0.2s ease-out',
        'accordion-up': 'accordion-up 0.2s ease-out',
      },
    },
  },
  plugins: [tailwindcssAnimate],
};
