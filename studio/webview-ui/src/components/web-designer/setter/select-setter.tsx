import type { ComponentProps } from 'react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import type { BaseSetterProps } from './types';

interface SelectSetterProps extends BaseSetterProps {
	label?: string;
	placeholder?: string;
	options?: { label: string; value: string | number; disabled?: boolean }[];
	onCloseAutoFocus?: ComponentProps<typeof SelectContent>['onCloseAutoFocus'];
}

/** Radix reserves the empty string for clearing. Prefix option keys so inherited styles can use an explicit empty value. */
export function SelectSetter({ label, value, onChange, placeholder = '请选择', options = [], disabled, onCloseAutoFocus }: SelectSetterProps) {
	const selected = options.find(option => String(option.value) === String(value));
	return <Select value={selected ? ':' + selected.value : ''} onValueChange={key => onChange(key.slice(1))} disabled={disabled}>
		<SelectTrigger aria-label={label} size="sm" className="w-full">
			<SelectValue placeholder={placeholder} />
		</SelectTrigger>
		<SelectContent onCloseAutoFocus={onCloseAutoFocus}>
			{options.map(option => <SelectItem data-value={option.value} key={option.value} value={':' + option.value} disabled={option.disabled}>
				{option.label}
			</SelectItem>)}
		</SelectContent>
	</Select>;
}
