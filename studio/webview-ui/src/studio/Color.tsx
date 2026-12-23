/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Input } from '../components/ui/input';

/** Render actual color controls rather than exposing CSS variable names on the canvas. */
export function Color({ label, value, change }: { label: string; value: string; change: (value: string) => void }) {
	return <label className="site-color">{label}
		<span>{value.toUpperCase()}<Input type="color" value={value} aria-label={label} onChange={event => change(event.target.value)} /></span>
	</label>;
}
