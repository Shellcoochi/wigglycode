import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

/** Use the shadcn NativeSelect pattern for grouped options and forms that rely on browser validation or selectedIndex. */
export function NativeSelect({ className, ...props }: ComponentProps<'select'>) {
	return <select data-slot="native-select" className={cn(
		'rounded-md border border-input bg-transparent text-sm shadow-xs outline-none transition-colors focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50',
		className)} {...props} />;
}
