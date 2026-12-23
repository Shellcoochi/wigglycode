/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createContext, useCallback, useContext, useState, type ComponentProps, type PropsWithChildren, type ReactNode } from 'react';
import { shippingIssue } from '../../runtime/projection.mjs';
import type { Table } from '../../src/application';
import { nextOrderActions, priceCents, useQuery, type Fulfillment, type Order, type OrderItem, type Records } from './applicationRecords';
import { Button } from './components/ui/button';
import { Input } from './components/ui/input';
import { ActionButton } from './studio/controls';
import { dateFormat, type Row } from './studio/RecordFields';
import './shop.css';

interface Cart {
	shipping?: Order['shipping'];
	items: OrderItem[];
	requestId?: string;
	phase?: 'review' | 'sending' | 'failed';
	error?: string;
	receipt?: Order;
}

interface ShopSession {
	allowed: (table: Table, action: 'order' | 'manageOrders' | 'fulfill') => boolean;
	designing: boolean;
	login?: () => void;
	records: Records;
}

interface CartStore extends ShopSession {
	carts: Map<string, Cart>;
	save: (table: Table, cart: Cart) => void;
	favorites: Map<string, FavoriteUpdate>;
	setFavorite: (table: Table, productId: number, favorite: boolean, before: number[]) => void;
}

interface FavoriteUpdate {
	ids?: number[];
	pending?: number;
	error?: string;
}

const CartContext = createContext<CartStore | undefined>(undefined);
const FavoritesContext = createContext<number[] | undefined>(undefined);

/** Keep independent carts across site navigation and stock refreshes, scoped to this account. */
export function ShoppingSession({ children, ...session }: PropsWithChildren<ShopSession>) {
	const [carts, setCarts] = useState(() => new Map<string, Cart>());
	const [favorites, update] = useState(() => new Map<string, FavoriteUpdate>());
	function save(table: Table, cart: Cart) {
		setCarts(previous => new Map(previous).set(table.id, cart));
	}
	/** Publish the confirmed set to every instance. Only one write per catalog can be in flight. */
	async function setFavorite(table: Table, productId: number, favorite: boolean, before: number[]) {
		const publish = (next: FavoriteUpdate) => update(previous => new Map(previous).set(table.id, next));
		publish({ ids: before, pending: productId });
		try {
			publish({ ids: await session.records.setFavorite(table, productId, favorite) });
		} catch (error) {
			// The server may have committed before the response was lost. Re-read instead of rolling back.
			publish({ error: error.message });
		}
	}
	return <CartContext.Provider value={{ ...session, carts, save, favorites, setFavorite }}>{children}</CartContext.Provider>;
}

const yuan = new Intl.NumberFormat('zh-CN');
export function money(cents: number | bigint) {
	const amount = BigInt(cents);
	const absolute = amount < 0n ? -amount : amount;
	return (amount < 0n ? '−¥' : '¥') + yuan.format(absolute / 100n) + '.' + String(absolute % 100n).padStart(2, '0');
}

/** A changed line starts a new order. Retrying an unchanged checkout keeps its request ID. */
export function changeQuantity(cart: Cart, productId: number, quantity: number): Cart {
	const items = cart.items.filter(item => item.productId !== productId);
	if (quantity > 0) { items.push({ productId, quantity }); }
	return { items, ...(cart.shipping && { shipping: cart.shipping }) };
}

export function reviewOrder(cart: Cart): Cart {
	return { ...cart, requestId: cart.requestId ?? crypto.randomUUID(), phase: 'review' };
}

const orderLabels = { pay: '登记收款', ship: '登记发货', cancel: '取消订单', refund: '登记全额退款' };
const completed = { pay: '已收款', ship: '已发货', cancel: '已取消', refund: '已退款' };

/** Each confirmation identifies the order and records an already completed offline action. */
function FulfillmentForm({ order, apply }: { order: Order; apply: (operation: Fulfillment) => Promise<void> }) {
	const [action, choose] = useState<Fulfillment['action']>();
	const [pending, setPending] = useState(false);
	const [error, report] = useState('');
	if (!action) {
		return <footer className="order-actions">{nextOrderActions(order).map(value =>
			<Button key={value} variant={value === 'pay' || value === 'ship' ? 'default' : 'outline'}
				onClick={() => { choose(value); report(''); }}>{orderLabels[value]}</Button>
		)}</footer>;
	}
	const notice = {
		pay: '核实款项到账后登记，系统不会发起扣款。',
		ship: '物流单号会显示在会员的订单中。',
		refund: '确认全额退款已完成，已发货的商品须先收回。登记后商品全部回库。',
		cancel: '确认尚未收款。取消后商品全部回库，不能再收款。'
	};
	return <form className="order-confirm" onSubmit={async event => {
		event.preventDefault();
		const reference = String(new FormData(event.currentTarget).get('reference') ?? '').trim();
		if (action !== 'cancel' && (!reference || /\s/.test(reference))) { report('请输入不含空白的单号'); return; }
		const operation: Fulfillment = action === 'cancel' ? { action }
			: action === 'ship' ? { action, reference } : { action, reference, amountCents: order.totalCents };
		report('');
		setPending(true);
		try {
			await apply(operation);
		} catch (error) {
			report(error.message);
			setPending(false);
		}
	}}>
		<strong>{orderLabels[action]} · 订单 #{order.id} · {money(order.totalCents)}</strong>
		<small>{notice[action]}</small>
		{action !== 'cancel' && <label>{action === 'ship' ? '物流单号' : action === 'pay' ? '收款流水号' : '退款流水号'}
			<Input name="reference" disabled={pending} maxLength={96} required />
		</label>}
		{error && <p className="issue" role="alert">{error}</p>}
		<footer className="order-actions">
			<Button disabled={pending} type="submit">{pending ? '提交中…' : '确认' + orderLabels[action]}</Button>
			<Button disabled={pending} type="button" variant="outline" onClick={() => choose(undefined)}>返回</Button>
		</footer>
	</form>;
}

/** Sum only visible posted movements, keeping cents exact across large order batches. */
function Reconciliation({ orders }: { orders: Order[] }) {
	const [statement, change] = useState('');
	let paid = 0n;
	let refunded = 0n;
	for (const order of orders) {
		for (const entry of order.events) {
			if (entry.action === 'pay') { paid += BigInt(entry.amountCents); }
			if (entry.action === 'refund') { refunded += BigInt(entry.amountCents); }
		}
	}
	const net = paid - refunded;
	const [whole, fraction = ''] = statement.split('.');
	const diff = /^\d+(?:\.\d{1,2})?$/.test(statement) ? BigInt(whole + fraction.padEnd(2, '0')) - net : undefined;
	return <details className="order-check">
		<summary>对账 · 净收款 <strong>{money(net)}</strong></summary>
		<p>当前可见的全部订单 · 收款 {money(paid)} · 退款 {money(refunded)}</p>
		<label>外部账单净收款（元）
			<Input value={statement} maxLength={26} inputMode="decimal" placeholder="输入同一范围的账单金额" onChange={event => change(event.target.value)} />
		</label>
		{statement && <p role="status">{diff === undefined ? '请输入金额，最多两位小数' : diff === 0n ? '账单相符' : '账单与系统差额 ' + money(diff)}</p>}
	</details>;
}

/** Receipts contain the product names and prices at checkout, independent of later edits. */
function Orders({ records, table, manager, latest, refresh, fulfill }: {
	records: Records; table: Table; manager: boolean; latest?: number; refresh: () => void; fulfill: boolean;
}) {
	const [revision, setRevision] = useState(0);
	const [recent, setRecent] = useState<number>();
	const [filter, search] = useState('');
	const { data, error } = useQuery(useCallback(signal => records.orders(table, signal), [records, table, latest, revision]));
	const query = filter.trim();
	const visible = data?.filter(order => !query || String(order.id) === query || order.events.some(event => event.reference?.includes(query)));
	return <section className="shop-orders">
		<header><h3>{manager ? '全部订单' : '我的订单'}</h3>
			<ActionButton title="刷新订单" icon="refresh" variant="ghost" onClick={() => setRevision(value => value + 1)} />
		</header>
		{error && <p role="alert" className="issue">{error}</p>}
		{!data && !error && <p className="muted">正在加载订单…</p>}
		{data?.length === 0 && <p className="muted">暂无订单</p>}
		{manager && !!data?.length && <>
			<Reconciliation orders={data} />
			<Input aria-label="查找订单" placeholder="按订单编号、流水号或物流单号查找" value={filter} onChange={event => search(event.target.value)} />
			{!visible?.length && <p className="muted">没有匹配的订单</p>}
		</>}
		{visible?.map(order => <details className="order-receipt" key={order.id} open={recent === order.id}>
			<summary>订单 #{order.id}
				<span className="order-state">{order.events.length ? completed[order.events.at(-1)!.action] : '待收款'}</span>
				{manager && <span>{order.member}</span>}
				<small>{dateFormat.format(new Date(order.createdAt))}</small>
				<strong>{money(order.totalCents)}</strong>
			</summary>
			{order.shipping && <p>收货信息　{order.shipping.recipient}　{order.shipping.phone}　{order.shipping.address}</p>}
			{order.items.map(line => <div key={line.productId}>
				<span>{line.name}</span><small>{money(line.priceCents)} × {line.quantity}</small>
				<span>{money(line.priceCents * line.quantity)}</span>
			</div>)}
			{!!order.events.length && <ol className="order-events">
				{order.events.map(event => <li key={event.action}>
					<small>{dateFormat.format(new Date(event.createdAt))}</small>
					<span>{completed[event.action]}{event.amountCents > 0 && ' ' + money(event.amountCents)}</span>
					{event.reference && <span>{event.action === 'ship' ? '物流单号 ' : '流水号 '}{event.reference}</span>}
					{event.actor && <small>{event.actor}</small>}
				</li>)}
			</ol>}
			{fulfill && <FulfillmentForm order={order} apply={async operation => {
				await records.fulfill(table, order.id, operation);
				setRecent(order.id);
				setRevision(value => value + 1);
				if (operation.action === 'cancel' || operation.action === 'refund') { refresh(); }
			}} />}
		</details>)}
	</section>;
}

type ProductActionProps = ComponentProps<typeof Button> & {
	table: Table;
	row: Row;
	action: 'cart' | 'favorite';
};

/** Read the row at click time. The detail dialog and the repeated card share one authorized cart. */
export function ProductAction({ table, row, action, children, ...props }: ProductActionProps) {
	const { allowed, carts, save, favorites, setFavorite, designing } = useContext(CartContext)!;
	const ids = useContext(FavoritesContext);
	if (!allowed(table, 'order')) { return null; }
	if (action === 'favorite') {
		const pending = favorites.get(table.id)?.pending;
		const saved = ids?.includes(row.id);
		return <Button {...props} type="button" aria-pressed={saved} aria-busy={pending === row.id}
			disabled={!ids || pending !== undefined} onClick={() => setFavorite(table, row.id, !saved, ids!)}>
			{pending === row.id ? '保存中…' : saved ? '取消收藏' : children}
		</Button>;
	}
	const cart = carts.get(table.id) ?? { items: [] };
	const quantity = cart.items.find(item => item.productId === row.id)?.quantity ?? 0;
	const available = Number(row[table.catalog!.stockField]);
	const disabled = !!table.activeFieldId && !row[table.activeFieldId];
	return <Button {...props} type="button" disabled={!designing && (!!cart.phase || disabled || quantity >= available)}
		aria-live="polite" onClick={() => save(table, changeQuantity(cart, row.id, quantity + 1))}>
		{disabled ? '商品已下架' : !available ? '已售罄' : quantity >= available ? '已达库存上限'
			: quantity ? '再加一件（已选 ' + quantity + '）' : children}
	</Button>;
}

interface ShopProps {
	table: Table;
	rows: Row[];
	columns?: number;
	favoritesOnly?: boolean;
	children: (products: Row[]) => ReactNode;
	refresh: () => void;
}

/** Keep product display fields and customer permissions separate from table management. */
export function Shop({ table, rows, columns, favoritesOnly, children, refresh }: ShopProps) {
	const { carts, save, records, allowed, login, favorites, designing } = useContext(CartContext)!;
	const buyer = allowed(table, 'order');
	const manager = allowed(table, 'manageOrders');
	const { nameField, priceField, stockField } = table.catalog!;
	const products = rows.filter(row => !table.activeFieldId || row[table.activeFieldId]);
	const [revision, retry] = useState(0);
	// A write updates all mounted storefronts. Reopening a page or refreshing stock mounts
	// a new storefront, which needs fresh member data unless a write is still pending.
	const latest = favorites.get(table.id);
	const [onEntry] = useState(latest);
	const updated = latest !== onEntry || latest?.pending !== undefined ? latest : undefined;
	// Sample products stay editable on a favorites-only canvas. Preview uses its own member data.
	const snapshot = designing && favoritesOnly ? products.map(row => row.id) : !buyer || designing ? [] : updated?.ids;
	const { data: saved, error } = useQuery(useCallback(signal => records.favorites(table, signal), [records, table, revision, updated]), snapshot);
	const visible = favoritesOnly ? products.filter(row => saved?.includes(row.id)) : products;
	const stock = new Map(products.map(row => [row.id, Number(row[stockField])]));
	const cart: Cart = carts.get(table.id) ?? { items: [] };
	const quantities = new Map(cart.items.map(item => [item.productId, item.quantity]));
	const lines = rows.filter(row => quantities.has(row.id)).map(row => ({
		id: row.id, name: String(row[nameField]), price: priceCents(row[priceField]),
		quantity: quantities.get(row.id)!, available: stock.get(row.id) ?? 0
	}));
	const total = lines.reduce((sum, item) => sum + item.price * item.quantity, 0);
	const tooLarge = !Number.isSafeInteger(total);
	const shortage = lines.some(item => item.quantity > item.available);
	const sending = cart.phase === 'sending';

	async function submit() {
		// Keep the address editable until an actual request may have reached the server.
		const problem = table.shipping && shippingIssue(cart.shipping);
		if (problem) {
			save(table, { ...cart, error: problem });
			return;
		}
		save(table, { ...cart, phase: 'sending', error: undefined });
		try {
			const receipt = await records.placeOrder(table, { requestId: cart.requestId!, items: cart.items, shipping: cart.shipping });
			save(table, { items: [], receipt });
			refresh();
		} catch (error) {
			save(table, { ...cart, phase: 'failed', error: error.message });
		}
	}

	if (favoritesOnly && !buyer) {
		return login ? <Button onClick={login}>登录后查看收藏</Button> : <p className="muted">仅会员可查看个人收藏</p>;
	}
	return <section className="shop" aria-label={table.name}>
		<div className="shop-main" data-cart={buyer}>
			<div className="shop-catalog" data-columns={columns}>
				{error && <p role="alert" className="issue">{error}
					<ActionButton icon="refresh" onClick={() => retry(value => value + 1)}>重新加载收藏</ActionButton>
				</p>}
				{updated?.error && <p role="alert" className="issue">未能确认收藏操作 · {updated.error}</p>}
				{favoritesOnly && !saved && !error && <p className="muted">正在加载收藏…</p>}
				{!visible.length && (!favoritesOnly || saved) && <p className="muted">{favoritesOnly ? '还没有收藏的在售商品' : '暂无在售商品'}</p>}
				<FavoritesContext.Provider value={saved}>{children(visible)}</FavoritesContext.Provider>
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
					{table.shipping && cart.phase && <fieldset disabled={sending || cart.phase === 'failed'}>
						<legend>收货信息</legend>
						{(['recipient', 'phone', 'address'] as const).map(key =>
							<label key={key}>{{ recipient: '收件人', phone: '联系电话', address: '收货地址' }[key]}
								<Input required value={cart.shipping?.[key] ?? ''} onChange={event => save(table, {
									...cart, error: undefined, shipping: { recipient: '', phone: '', address: '', ...cart.shipping, [key]: event.target.value }
								})} />
							</label>)}
					</fieldset>}
					{cart.error && <p className="issue" role="alert">{cart.error}</p>}
					{cart.phase ? <div className="shop-confirm">
						<Button variant="outline" disabled={sending} onClick={() => save(table, { ...cart, phase: undefined, requestId: undefined, error: undefined })}>返回修改</Button>
						<Button disabled={sending || (cart.phase !== 'failed' && (shortage || tooLarge))} onClick={submit}>
							{sending ? '提交中…' : cart.phase === 'failed' ? '重试下单' : '确认下单'}
						</Button>
					</div> : <Button disabled={shortage || tooLarge} onClick={() => save(table, reviewOrder(cart))}>去结算</Button>}
				</>}
			</section>}
		</div>
		{login && <Button onClick={login}>登录后下单</Button>}
		{!favoritesOnly && (buyer || manager) && <Orders records={records} table={table} manager={manager} latest={cart.receipt?.id}
			refresh={refresh} fulfill={allowed(table, 'fulfill')} />}
	</section>;
}
