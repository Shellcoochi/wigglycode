/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type FormEvent } from 'react';
import type { Application, Field, Table } from '../../src/application';
import { autofillFields, type FormLookup } from '../../src/formEvents';
import type { PageSchema } from '../../src/pageModel';
import type { Records } from './applicationRecords';
import { Button } from './components/ui/button';
import { Button as FormButton } from './components/web-designer/material/button/button';
import { TextInput } from './components/web-designer/material/text-input/text-input';
import { getBindingContext, SafeRenderer } from './components/web-designer/renderer';
import { assignedValues, dependsOn, lookupProblem } from './formLookups';
import { fieldFor, FieldInput, pageFor, tableFor, type Choices, type Row, type Value } from './studio/RecordFields';

type Values = Record<string, Value>;
type Transition = NonNullable<Table['workflow']>['transitions'][number];
type Problem = { field: string; message: string };

interface Props {
	app: Application;
	table: Table;
	forms: Record<string, PageSchema>;
	records: Records;
	choices: Choices;
	initial?: Values;
	editing: boolean;
	submit: (record: Values) => void;
	busy: boolean;
	transition?: { step: Transition; cancel: () => void };
}

function decode(field: Field, value: FormDataEntryValue | null, previous?: Value): Value {
	if (value === '' || value === null) { return null; }
	switch (field.type) {
		case 'reference':
		case 'number': return Number(value);
		case 'boolean': return value === 'true';
		case 'datetime':
			if (typeof previous === 'string' && Date.parse(previous) === Date.parse(String(value))) { return previous; }
			return String(value);
		default: return String(value);
	}
}

/** Only the calculated controls subscribe to lookup changes. Keep the other inputs mounted. */
const DerivedContext = createContext<Values>({});

function DerivedInput(props: ComponentProps<typeof FieldInput>) {
	const values = useContext(DerivedContext);
	const id = props.field.id;
	const value = Object.hasOwn(values, id) ? values[id] : props.initial;
	return <FieldInput {...props} derived key={JSON.stringify(value)} initial={value} />;
}

/** The page's custom form and the current workflow operation share the same input types. */
function StepFields({ app, table, choices, initial, transition }: Props) {
	const { step, cancel } = transition!;
	return <div className="flow-confirm">
		<div className="flow-route"><strong>{step.name}</strong><span>{step.from} → {step.to}</span></div>
		{step.fields?.map(id => {
			const field = fieldFor(table, id);
			const required = field.required || !!step.required?.includes(id);
			return <label key={id}>
				<span>{field.label}{required && <b aria-hidden="true"> *</b>}</span>
				<FieldInput app={app} table={table} choices={choices} field={{ ...field, required }}
					props={{ multiline: field.multiline }} initial={initial![id]} />
			</label>;
		})}
		<footer>
			<Button type="button" size="sm" variant="outline" onClick={cancel}>取消</Button>
			<Button type="submit" size="sm">确认{step.name}</Button>
		</footer>
	</div>;
}

/** Keep designer-authored layout, labels and submit controls. Backfilled outputs cannot be edited. */
function DesignedFields({ app, table, forms, initial, choices, editing }: Props) {
	const schema = forms[table.id];
	const context = useMemo(() => getBindingContext(schema), [schema]);
	const components = useMemo(() => {
		const derived = autofillFields(table);
		return {
			TextInput(props: ComponentProps<typeof TextInput> & { 'data-field'?: string }) {
				const id = props['data-field'];
				if (!id) { return <TextInput {...props} />; }
				const Control = derived.has(id) ? DerivedInput : FieldInput;
				return <Control app={app} table={table} choices={choices} field={fieldFor(table, id)}
					props={props} initial={initial?.[id]} editing={editing} />;
			},
			Button(props: ComponentProps<typeof FormButton> & { 'data-action'?: string }) {
				return <FormButton {...props} type={props['data-action'] === 'submit' ? 'submit' : 'button'} />;
			}
		};
	}, [app, table, choices, initial, editing]);
	return <SafeRenderer schema={schema.components} components={components} {...context} />;
}

interface LookupRequest {
	key: Value;
	controller: AbortController;
	result: Promise<Row[]>;
}

/** A field blur and the following submit can share one pending request. The server validates
 * the source again when saving. No keystroke starts a request and no stale response can win. */
export function RecordForm(props: Props) {
	const { app, table, records, initial, editing, transition, submit, busy } = props;
	const fields = transition ? transition.step.fields ?? [] : pageFor(app, table).fields;
	const lookups = table.form?.lookups ?? [];
	const pending = useRef(new Map<FormLookup, LookupRequest>());
	const form = useRef<HTMLFormElement>(null);
	const [derived, display] = useState<Values>({});
	const [problem, report] = useState<Problem>();
	const [checking, setChecking] = useState(false);
	const [invalid, focus] = useState<string>();
	useEffect(() => {
		const requests = pending.current;
		return () => {
			for (const request of requests.values()) { request.controller.abort(); }
			requests.clear();
		};
	}, []);
	useLayoutEffect(() => {
		if (!checking && invalid) {
			form.current!.querySelector<HTMLElement>('[data-field="' + invalid + '"]')?.focus();
			focus(undefined);
		}
	}, [checking, invalid]);

	/** Never post an output control or an unchanged, potentially masked reference. */
	function read(element: HTMLFormElement) {
		const data = new FormData(element);
		const outputs = autofillFields(table);
		const changes: Values = {};
		for (const id of fields) {
			if (!data.has(id) || outputs.has(id)) { continue; }
			const value = decode(fieldFor(table, id), data.get(id), initial?.[id]);
			if (!editing || value !== initial?.[id]) { changes[id] = value; }
		}
		return changes;
	}

	/** Editing a comparator invalidates its old decision, but does not erase a matching output. */
	function invalidate(rule: FormLookup, clearOutputs: boolean) {
		pending.current.get(rule)?.controller.abort();
		pending.current.delete(rule);
		if (clearOutputs && rule.assign.length) {
			display(values => rule.assign.every(pair => values[pair.target] === null)
				? values : { ...values, ...assignedValues(rule) });
		}
	}

	async function check(rule: FormLookup, values: Values) {
		const key = values[rule.field];
		if (key == null) { invalidate(rule, true); return; }
		let request = pending.current.get(rule);
		if (!request || request.key !== key) {
			invalidate(rule, !!request);
			const controller = new AbortController();
			const columns = new Set([...rule.assign, ...rule.checks].map(item => item.source));
			const query = new URLSearchParams({ [rule.match]: String(key) });
			const reader = { ...records, reading: true };
			const result = reader.list(tableFor(app, rule.tableId), query.toString(), controller.signal, [...columns]);
			request = { controller, result, key };
			pending.current.set(rule, request);
		}
		try {
			const [source] = await request.result;
			if (request.controller.signal.aborted) { return; }
			if (rule.assign.length) { display(current => ({ ...current, ...assignedValues(rule, source) })); }
			return lookupProblem(table, rule, values, source);
		} catch (error) {
			if (request.controller.signal.aborted) { return; }
			return { field: rule.field, message: error.message };
		} finally {
			if (pending.current.get(rule) === request) { pending.current.delete(rule); }
		}
	}

	/** Text fields look up the completed value on blur. A picker commits immediately. */
	async function inspect(input: HTMLElement, event: 'blur' | 'change') {
		const id = input.dataset.field;
		if (checking || busy || !id || (event === 'blur' && input.tagName === 'SELECT')) { return; }
		const rules = lookups.filter(rule => dependsOn(rule, id));
		if (!rules.length) { return; }
		if (event === 'change') {
			report(undefined);
			for (const rule of rules) { invalidate(rule, rule.field === id); }
			if (input.tagName !== 'SELECT') { return; }
		}
		const values = { ...initial, ...read(form.current!) };
		const results = await Promise.all(rules.map(rule => check(rule, values)));
		const issue = results.find(item => item);
		if (issue) { report(issue); }
	}

	async function save(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const changes = read(event.currentTarget);
		const submitDraft = transition && transition.step.from === table.workflow!.initial;
		const keys = Object.keys(changes);
		const rules = lookups.filter(rule => !editing || submitDraft || keys.some(id => dependsOn(rule, id)));
		if (rules.length) {
			setChecking(true);
			const values = { ...initial, ...changes };
			const results = await Promise.all(rules.map(rule => check(rule, values)));
			if (!form.current) { return; }
			setChecking(false);
			const issue = results.find(item => item);
			report(issue);
			if (issue) {
				if (fields.includes(issue.field)) { focus(issue.field); }
				return;
			}
		}
		submit(changes);
	}

	return <form ref={form} className="record-form" onSubmit={save}
		onBlur={event => void inspect(event.target, 'blur')}
		onChange={event => void inspect(event.target as HTMLElement, 'change')}>
		<fieldset disabled={busy || checking}>
			<DerivedContext.Provider value={derived}>
				{transition ? <StepFields {...props} /> : <DesignedFields {...props} />}
			</DerivedContext.Provider>
		</fieldset>
		{checking && <p className="muted" role="status">正在核对关联数据…</p>}
		{problem && <p className="issue" role="alert">{problem.message}</p>}
	</form>;
}
