import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

/**
 * Badge — etichetta squadrata (2px) come il badge del portale clienti.
 * Le varianti di stato leggono i token --status-* di index.css: sono il
 * punto d'arrivo per le mappe di stato delle pagine (oggi ancora con colori
 * Tailwind scritti a mano).
 */
const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 text-[11px] font-medium leading-4 whitespace-nowrap transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-primary/15 text-foreground',
        secondary: 'border-transparent bg-secondary text-secondary-foreground',
        destructive: 'border-transparent bg-status-danger-soft text-status-danger-foreground',
        outline: 'border-border bg-transparent text-foreground',
        success: 'border-transparent bg-status-success-soft text-status-success-foreground',
        warning: 'border-transparent bg-status-warning-soft text-status-warning-foreground',
        danger: 'border-transparent bg-status-danger-soft text-status-danger-foreground',
        info: 'border-transparent bg-status-info-soft text-status-info-foreground',
        neutral: 'border-transparent bg-status-neutral-soft text-status-neutral-foreground',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return <div className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export { Badge, badgeVariants };
