import { Toaster as Sonner } from 'sonner';
import { useTheme } from '@/hooks/use-theme';

type ToasterProps = React.ComponentProps<typeof Sonner>;

/**
 * Toast — colori, raggio e font arrivano dai token (vedi la sezione Sonner
 * in index.css, che mappa anche i `richColors` sui token --status-*).
 * Il tema segue quello dell'admin: senza, i toast restavano chiari in dark.
 */
const Toaster = ({ ...props }: ToasterProps) => {
  const { resolvedTheme } = useTheme();
  return (
    <Sonner
      theme={resolvedTheme}
      className="toaster group"
      toastOptions={{
        classNames: {
          toast:
            'group toast font-sans group-[.toaster]:bg-popover group-[.toaster]:text-popover-foreground group-[.toaster]:border-border group-[.toaster]:shadow-elevated',
          description: 'group-[.toast]:text-muted-foreground',
          actionButton: 'group-[.toast]:bg-primary group-[.toast]:text-primary-foreground',
          cancelButton: 'group-[.toast]:bg-muted group-[.toast]:text-muted-foreground',
        },
      }}
      {...props}
    />
  );
};

export { Toaster };
