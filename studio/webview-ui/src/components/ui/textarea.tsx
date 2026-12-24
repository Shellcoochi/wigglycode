import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

/** Multiline counterpart to Input. Keep the caller's row count and resize behavior. */
export function Textarea({ className, ...props }: ComponentProps<'textarea'>) {
	return <textarea data-slot="textarea" className={cn(
		'flex min-h-16 w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm shadow-xs outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50',
		className)} {...props} />;
}
