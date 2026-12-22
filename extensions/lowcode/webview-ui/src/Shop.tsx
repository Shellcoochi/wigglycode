/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createContext, useCallback, useContext, useState, type PropsWithChildren } from 'react';
import type { Application, Table } from '../../src/application';
import { priceCents, useQuery, type Order, type OrderItem, type Records } from './applicationRecords';
import { Button } from './components/ui/button';
import { ActionButton } from './studio/controls';
import { dateFormat, fieldFor, pageFor, valueOf, type Choices } from './studio/RecordFields';

interface Cart {
	items: OrderItem[];
	requestId?: string;
	phase?: 'review' | 'sending' | 'failed';
	error?: string;
	receipt?: Order;
}

interface ShopSession {
	allowed: (table: Table, action: 'order' | 'manageOrders') => boolean;
	login?: () => void;
	records: Records;
}

interface CartStore extends ShopSession {
	carts: Map<string, Cart>;
	save: (table: Table, cart: Cart) => void;
}

const CartContext = createContext<CartStore | undefined>(undefined);

/** Keep independent carts across site navigation and stock refreshes, scoped to this account. */
export function ShoppingSession({ children, ...session }: PropsWithChildren<ShopSession>) {
	const [carts, setCarts] = useState(() => new Map<string, Cart>());
	function save(table: Table, cart: Cart) {
		setCarts(previous => new Map(previous).set(table.id, cart));
	}
	return <CartContext.Provider value={{ ...session, carts, save }}>{children}</CartContext.Provider>;
}

const yuan = new Intl.NumberFormat('zh-CN');
function money(cents: number) {
	return '¥' + yuan.format(Math.floor(cents / 100)) + '.' + String(cents % 100).padStart(2, '0');
}

/** A changed line starts a new order. Retrying an unchanged checkout keeps its request ID. */
export function changeQuantity(cart: Cart, productId: number, quantity: number): Cart {
	const items = cart.items.filter(item => item.productId !== productId);
	if (quantity > 0) { items.push({ productId, quantity }); }
	return { items };
}

export function reviewOrder(cart: Cart): Cart {
	return { ...cart, requestId: cart.requestId ?? crypto.randomUUID(), phase: 'review' };
}

/** Receipts contain the product names and prices at checkout, independent of later edits. */
function Orders({ records, table, manager, latest }: { records: Records; table: Table; manager: boolean; latest?: number }) {
	const [revision, setRevision] = useState(0);
	const { data, error } = useQuery(useCallback(signal => records.orders(table, signal), [records, table, latest, revision]));
	return <section className="shop-orders">
		<header><h3>{manager ? '全部订单' : '我的订单'}</h3>
			<ActionButton title="刷新订单" icon="refresh" variant="ghost" onClick={() => setRevision(value => value + 1)} />
		</header>
		{error && <p role="alert" className="issue">{error}</p>}
		{!data && !error && <p className="muted">正在加载订单…</p>}
		{data?.length === 0 && <p className="muted">暂无订单</p>}
		{data?.map(order => <details key={order.id}>
			<summary>订单 #{order.id}
				{manager && <span>{order.member}</span>}
				<small>{dateFormat.format(new Date(order.createdAt))}</small>
				<strong>{money(order.totalCents)}</strong>
			</summary>
			{order.items.map(line => <div key={line.productId}>
				<span>{line.name}</span><small>{money(line.priceCents)} × {line.quantity}</small>
				<span>{money(line.priceCents * line.quantity)}</span>
			</div>)}
		</details>)}
	</section>;
}

interface ShopProps {
	app: Application;
	table: Table;
	data: Choices;
	refresh: () => void;
}

/** Keep product display fields and customer permissions separate from table management. */
export function Shop({ app, table, data, refresh }: ShopProps) {
	const { carts, save, records, allowed, login } = useContext(CartContext)!;
	const buyer = allowed(table, 'order');
	const manager = allowed(table, 'manageOrders');
	const { nameField, priceField, stockField } = table.catalog!;
	const columns = pageFor(app, table).columns
		.filter(id => ![nameField, priceField, stockField, table.activeFieldId].includes(id))
		.map(id => fieldFor(table, id));
	const products = data[table.id].filter(row => !table.activeFieldId || row[table.activeFieldId]);
	const stock = new Map(products.map(row => [row.id, Number(row[stockField])]));
	const cart: Cart = carts.get(table.id) ?? { items: [] };
	const quantities = new Map(cart.items.map(item => [item.productId, item.quantity]));
	const lines = data[table.id].filter(row => quantities.has(row.id)).map(row => ({
		id: row.id, name: String(row[nameField]), price: priceCents(row[priceField]),
		quantity: quantities.get(row.id)!, available: stock.get(row.id) ?? 0
	}));
	const total = lines.reduce((sum, item) => sum + item.price * item.quantity, 0);
	const tooLarge = !Number.isSafeInteger(total);
	const shortage = lines.some(item => item.quantity > item.available);
	const sending = cart.phase === 'sending';

	async function submit() {
		save(table, { ...cart, phase: 'sending', error: undefined });
		try {
			const receipt = await records.placeOrder(table, { requestId: cart.requestId!, items: cart.items });
			save(table, { items: [], receipt });
			refresh();
		} catch (error) {
			save(table, { ...cart, phase: 'failed', error: error.message });
		}
	}

	return <section className="shop" aria-label={table.name}>
		<div className="shop-main" data-cart={buyer}>
			<div className="shop-products">
				{!products.length && <p className="muted">暂无在售商品</p>}
				{products.map(row => {
					const available = stock.get(row.id)!;
					const quantity = quantities.get(row.id) ?? 0;
					return <article key={row.id}>
						<h3>{row[nameField]}</h3>
						{columns.map(field => row[field.id] !== null && row[field.id] !== '' &&
							<p key={field.id}><span>{field.label}</span>{valueOf(app, table, field, row, data)}</p>)}
						<div className="shop-price">
							<strong>{money(priceCents(row[priceField]))}</strong>
							<small>{available ? '库存 ' + available : '已售罄'}</small>
						</div>
						{buyer && <Button variant="outline" disabled={!!cart.phase || quantity >= available} aria-live="polite"
							onClick={() => save(table, changeQuantity(cart, row.id, quantity + 1))}>
							{!available ? '已售罄' : quantity >= available ? '已达库存上限' : quantity ? '再加一件（已选 ' + quantity + '）' : '加入购物车'}
						</Button>}
					</article>;
				})}
			</div>
			{buyer && <section className="shop-cart" aria-label="购物车">
				<header><h3>{cart.phase ? '确认订单' : '购物车'}</h3>
					<ActionButton icon="refresh" title="刷新库存" variant="ghost" onClick={refresh} disabled={sending} />
				</header>
				{cart.receipt ? <p role="status">订单 #{cart.receipt.id} 已提交，合计 {money(cart.receipt.totalCents)}</p>
					: !lines.length && <p className="muted">购物车还是空的</p>}
				{lines.map(line => <div className="shop-line" key={line.id}>
					<strong>{line.name}</strong>
					<span>{money(line.price)} × {line.quantity}</span>
					{!cart.phase && <div className="shop-stepper">
						<button aria-label={'减少' + line.name} onClick={() => save(table, changeQuantity(cart, line.id, line.quantity - 1))}>−</button>
						<span>{line.quantity}</span>
						<button aria-label={'增加' + line.name} disabled={line.quantity >= line.available}
							onClick={() => save(table, changeQuantity(cart, line.id, line.quantity + 1))}>+</button>
					</div>}
					{line.quantity > line.available && <small>{line.available ? '仅剩 ' + line.available + ' 件' : '已无库存'}</small>}
				</div>)}
				{lines.length > 0 && <>
					<div className="shop-total"><span>合计</span><strong>{tooLarge ? '金额超出范围' : money(total)}</strong></div>
					{cart.error && <p className="issue" role="alert">{cart.error}</p>}
					{cart.phase ? <div className="shop-confirm">
						<Button variant="outline" disabled={sending} onClick={() => save(table, { ...cart, phase: undefined, error: undefined })}>返回修改</Button>
						<Button disabled={sending || (cart.phase !== 'failed' && (shortage || tooLarge))} onClick={submit}>
							{sending ? '提交中…' : cart.phase === 'failed' ? '重试下单' : '确认下单'}
						</Button>
					</div> : <Button disabled={shortage || tooLarge} onClick={() => save(table, reviewOrder(cart))}>去结算</Button>}
				</>}
			</section>}
		</div>
		{login && <Button onClick={login}>登录后下单</Button>}
		{(buyer || manager) && <Orders records={records} table={table} manager={manager} latest={cart.receipt?.id} />}
	</section>;
}
