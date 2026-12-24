import type { ComponentProps } from 'react';
import * as CheckboxPrimitive from '@radix-ui/react-checkbox';
import { cn } from '@/lib/utils';

type CheckboxProps = Omit<ComponentProps<typeof CheckboxPrimitive.Root>, 'checked' | 'defaultChecked' | 'onCheckedChange'> & {
	checked: boolean;
	onCheckedChange: (checked: boolean) => void;
};

/** Match the local shadcn Switch and Select primitives, using the bundled Lucide icon mask. */
export function Checkbox({ className, onCheckedChange, ...props }: CheckboxProps) {
	return <CheckboxPrimitive.Root data-slot="checkbox"
		className={cn('peer size-4 shrink-0 rounded-[4px] border border-input bg-background shadow-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-primary data-[state=checked]:border-primary data-[state=checked]:text-primary-foreground', className)}
		onCheckedChange={value => onCheckedChange(value === true)} {...props}>
		<CheckboxPrimitive.Indicator data-slot="checkbox-indicator" className="grid place-items-center">
			<span aria-hidden="true" className="material-icon check" />
		</CheckboxPrimitive.Indicator>
	</CheckboxPrimitive.Root>;
}
