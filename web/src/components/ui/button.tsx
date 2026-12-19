// shadcn/ui Button, reduced to Open Guard's single primary style.
import type { ComponentProps } from 'react'
import { twMerge } from 'tailwind-merge'

export function Button({ className, ...props }: ComponentProps<'button'>) {
  return (
    <button
      data-slot="button"
      className={twMerge(
        'inline-flex min-h-11 min-w-11 touch-manipulation items-center justify-center px-4 py-2',
        'rounded-(--brand-radius) font-(weight:--brand-weight-label)',
        'bg-(--brand-accent) text-(--brand-on-accent) cursor-pointer aria-disabled:cursor-wait',
        className,
      )}
      {...props}
    />
  )
}
