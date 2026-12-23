/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { useState } from 'react';
import { Input } from '../components/ui/input';

/** Retain partial input locally. Only complete RGB values belong in the document and its history. */
export function Color({ label, value, change }: { label: string; value: string; change: (value: string) => void }) {
	const [draft, setDraft] = useState<string>();
	const invalid = draft !== undefined && !/^#?[0-9a-f]{6}$/i.test(draft);
	return <div className="site-color">{label}
		<span>
			<Input aria-label={label + '色值'} aria-invalid={invalid} spellCheck={false} value={draft ?? value.toUpperCase()}
				onChange={event => {
					const input = event.target.value.trim();
					setDraft(input);
					if (/^#?[0-9a-f]{6}$/i.test(input)) { change('#' + input.replace(/^#/, '')); }
				}}
				onBlur={() => setDraft(undefined)}
				onKeyDown={event => { if (event.key === 'Enter') { event.currentTarget.blur(); } }} />
			{/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value) && <Input type="color" value={value.length === 4
				? '#' + [...value.slice(1)].map(char => char + char).join('') : value} aria-label={label} onChange={event => change(event.target.value)} />}
		</span>
	</div>;
}
