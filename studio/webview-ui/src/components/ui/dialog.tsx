import type { ComponentProps } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { cn } from '@/lib/utils';

export const Dialog = DialogPrimitive.Root;
export const DialogTitle = DialogPrimitive.Title;

/** The portal is outside the workbench grid. Restore its theme without copying the editor's layout constraints. */
export function DialogContent({ className, children, ...props }: ComponentProps<typeof DialogPrimitive.Content>) {
	return <DialogPrimitive.Portal>
		<div className="studio dialog-host">
			<DialogPrimitive.Overlay data-slot="dialog-overlay" className="fixed inset-0 z-40 bg-slate-950/35" />
			<DialogPrimitive.Content data-slot="dialog-content" asChild {...props}>
				<dialog open className={cn('fixed inset-0 z-50 m-auto rounded-xl border bg-background shadow-xl', className)}>
					{children}
				</dialog>
			</DialogPrimitive.Content>
		</div>
	</DialogPrimitive.Portal>;
}
