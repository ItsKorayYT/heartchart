<script lang="ts">
  import { price, priceDecimals } from '../../lib/market'
  import { roundPrice, roundQty } from '../../lib/trading/engine'
  import { instrumentSnapshot } from '../../lib/trading/store'
  import { defaultTradingConfig } from '../../lib/trading/types'
  import type { TradingDesk } from '../../lib/trading/desk.svelte'
  import type {
    AccountMode,
    FeeRole,
    OrderRole,
    OrderSide,
    OrderType,
    TimeInForce,
  } from '../../lib/trading/types'
  import type { Instrument, MarketStats } from '../../lib/exchanges/types'
  import {
    feeRoleLabel,
    money,
    orderTypeLabel,
    priceSourceLabel,
    quantity,
  } from './format'

  let {
    desk,
    instrument,
    stats,
    replay = false,
    onRequestChartLevel,
  }: {
    desk: TradingDesk
    instrument?: Instrument
    stats?: MarketStats
    replay?: boolean
    onRequestChartLevel?: (level: { kind: 'entry' | 'stop' | 'target'; price: number }) => void
  } = $props()

  type TicketType = 'market' | 'limit' | 'stop-market' | 'stop-limit' | 'take-profit' | 'stop-loss'

  interface ReviewOrder {
    side: OrderSide
    type: OrderType
    role: OrderRole
    label: string
    qty: number
    limitPrice?: number
    triggerPrice?: number
    reduceOnly: boolean
    postOnly: boolean
    timeInForce: TimeInForce
    leverage: number
    price: number
    fee: number
    feeRole: FeeRole
    margin: number
    notional: number
    attachedTp?: number
    attachedSl?: number
  }

  const ticketTypes: { value: TicketType; label: string }[] = [
    { value: 'market', label: 'Market' },
    { value: 'limit', label: 'Limit' },
    { value: 'stop-market', label: 'Stop market' },
    { value: 'stop-limit', label: 'Stop limit' },
    { value: 'take-profit', label: 'Take profit' },
    { value: 'stop-loss', label: 'Stop loss' },
  ]

  const account = $derived.by(() => {
    void desk.revision
    return desk.activeAccount()
  })
  const snapshot = $derived.by(() => {
    void desk.revision
    return desk.snapshot()
  })
  const mode = $derived<AccountMode>(account?.mode ?? 'perp')
  const currency = $derived(account?.currency ?? 'USD')
  const config = $derived(account?.state.config ?? defaultTradingConfig)

  let side = $state<OrderSide>('buy')
  let typeKey = $state<TicketType>('market')
  let priceText = $state('')
  let triggerText = $state('')
  let qtyText = $state('')
  let quoteText = $state('')
  let leverageText = $state('')
  let reduceOnly = $state(false)
  let postOnly = $state(false)
  let timeInForce = $state<TimeInForce>('GTC')
  const hintUid = $props.id()
  const postOnlyHintId = `paper-post-only-hint-${hintUid}`
  const timeInForceHintId = `paper-tif-hint-${hintUid}`
  let tpText = $state('')
  let slText = $state('')
  let review = $state<ReviewOrder | null>(null)
  let status = $state<{ ok: boolean; text: string } | null>(null)

  const snapshotInstrument = $derived(instrument ? instrumentSnapshot(instrument) : undefined)
  const base = $derived(instrument?.base ?? '')
  const quote = $derived(instrument?.quote ?? '')
  const sizeDigits = $derived(snapshotInstrument?.sizePrecision ?? 8)
  const maxLeverage = $derived(
    instrument?.maxLeverage && instrument.maxLeverage > 0 ? instrument.maxLeverage : 100,
  )
  const presets = $derived(
    (desk.preferences.sizePresets.length ? desk.preferences.sizePresets : [10, 25, 50, 75, 100]).slice(
      0,
      6,
    ),
  )

  const mapped = $derived.by(() => {
    if (typeKey === 'take-profit')
      return { type: 'stop-market' as OrderType, role: 'take-profit' as OrderRole }
    if (typeKey === 'stop-loss')
      return { type: 'stop-market' as OrderType, role: 'stop-loss' as OrderRole }
    if (typeKey === 'limit') return { type: 'limit' as OrderType, role: 'entry' as OrderRole }
    if (typeKey === 'stop-market')
      return { type: 'stop-market' as OrderType, role: 'entry' as OrderRole }
    if (typeKey === 'stop-limit')
      return { type: 'stop-limit' as OrderType, role: 'entry' as OrderRole }
    return { type: 'market' as OrderType, role: 'entry' as OrderRole }
  })
  const needsLimit = $derived(typeKey === 'limit' || typeKey === 'stop-limit')
  const needsTrigger = $derived(
    typeKey === 'stop-market' ||
      typeKey === 'stop-limit' ||
      typeKey === 'take-profit' ||
      typeKey === 'stop-loss',
  )
  // The engine only enforces post-only on plain limit orders and only models
  // time-in-force for orders that can rest in the book.
  const supportsPostOnly = $derived(typeKey === 'limit')
  const supportsTimeInForce = $derived(typeKey === 'limit' || typeKey === 'stop-limit')

  const statsPrice = $derived(stats?.price ?? stats?.markPrice ?? stats?.midPrice)
  const referencePrice = $derived.by(() => {
    const key = instrument?.key
    const state = account?.state
    const live =
      key && state ? (state.lastPrices[key]?.price ?? state.markPrices[key]?.price) : undefined
    if (live !== undefined && Number.isFinite(live) && live > 0) return live
    if (statsPrice !== undefined && Number.isFinite(statsPrice) && statsPrice > 0) return statsPrice
    return undefined
  })
  const decimals = $derived(priceDecimals(instrument, referencePrice ?? statsPrice))

  const qty = $derived(parseAmount(qtyText))
  const limitValue = $derived(needsLimit ? parseAmount(priceText) : undefined)
  const triggerValue = $derived(needsTrigger ? parseAmount(triggerText) : undefined)

  const leverageDefault = $derived(config.defaultLeverage > 0 ? config.defaultLeverage : 1)
  let leverageAccount = ''
  $effect(() => {
    const id = desk.activeId
    const fallback = leverageDefault
    if (id !== leverageAccount) {
      leverageAccount = id
      leverageText = String(fallback)
    }
  })
  const leverage = $derived(
    mode === 'spot'
      ? 1
      : clamp(parseAmount(leverageText) > 0 ? parseAmount(leverageText) : leverageDefault, 1, maxLeverage),
  )

  const currentPosition = $derived.by(() => {
    void desk.revision
    const key = instrument?.key
    if (!key) return undefined
    return desk.positions().find((view) => view.position.instrument.key === key)
  })
  const canReduce = $derived.by(() => {
    const view = currentPosition
    if (!view) return false
    return (
      (side === 'buy' && view.position.side === 'short') ||
      (side === 'sell' && view.position.side === 'long')
    )
  })
  const modeMismatch = $derived(
    !!instrument && (mode === 'spot') !== (instrument.type === 'spot'),
  )

  const estimate = $derived.by(() => {
    void desk.revision
    if (!instrument) return undefined
    return desk.estimate({
      instrument,
      side,
      type: mapped.type,
      role: mapped.role,
      qty,
      limitPrice: limitValue,
      triggerPrice: triggerValue,
      reduceOnly,
      postOnly: supportsPostOnly ? postOnly : undefined,
      timeInForce: supportsTimeInForce ? timeInForce : undefined,
      leverage,
    })
  })

  const blocking = $derived.by((): string | undefined => {
    if (!account) return 'No paper account is selected.'
    if (!instrument) return 'Choose a market on the chart to open a paper position.'
    if (modeMismatch)
      return `This is a ${mode === 'spot' ? 'spot' : 'perpetual'} paper account, but ${instrument.display} is a ${instrument.type === 'spot' ? 'spot' : instrument.type} market. Pick a matching account on the Account tab.`
    if (needsLimit && !((limitValue ?? 0) > 0)) return 'Enter a limit price greater than zero.'
    if (needsTrigger && !((triggerValue ?? 0) > 0)) return 'Enter a trigger price greater than zero.'
    if (!(qty > 0)) return 'Enter an order quantity greater than zero.'
    if (estimate?.error && !(estimate.price > 0)) return estimate.error
    if (reduceOnly && !canReduce)
      return 'Reduce only needs an open position on the opposite side of this order.'
    return undefined
  })

  let previousKey = ''
  $effect(() => {
    const key = instrument?.key ?? ''
    const reference = referencePrice ?? 0
    if (key !== previousKey) {
      previousKey = key
      priceText = ''
      triggerText = ''
      qtyText = ''
      quoteText = ''
      tpText = ''
      slText = ''
      review = null
      status = null
      if (reference > 0) seedPriceFields()
      return
    }
    if (reference > 0 && !priceText && !triggerText && !qtyText) seedPriceFields()
  })

  function clamp(value: number, min: number, max: number) {
    return Math.min(max, Math.max(min, value))
  }

  function parseAmount(value: string) {
    if (!value.trim()) return 0
    const parsed = Number(value.replace(/,/g, ''))
    return Number.isFinite(parsed) ? parsed : 0
  }

  function inputNumber(value: number, digits: number) {
    if (!Number.isFinite(value)) return ''
    const places = Math.max(0, Math.min(12, Math.trunc(digits)))
    const text = value.toFixed(places)
    return text.includes('.') ? text.replace(/0+$/, '').replace(/\.$/, '') : text
  }

  function roundToTick(value: number) {
    return snapshotInstrument ? roundPrice(snapshotInstrument, value) : value
  }

  function seedPriceFields() {
    const reference = referencePrice ?? 0
    if (!(reference > 0)) return
    const entryStop = side === 'buy' ? reference * 1.005 : reference * 0.995
    if (typeKey === 'limit') priceText = inputNumber(roundToTick(side === 'buy' ? reference * 0.999 : reference * 1.001), decimals)
    else if (typeKey === 'stop-limit') {
      triggerText = inputNumber(roundToTick(entryStop), decimals)
      priceText = inputNumber(roundToTick(entryStop), decimals)
    } else if (typeKey === 'stop-market') triggerText = inputNumber(roundToTick(entryStop), decimals)
    else if (typeKey === 'take-profit')
      triggerText = inputNumber(roundToTick(side === 'buy' ? reference * 0.98 : reference * 1.02), decimals)
    else if (typeKey === 'stop-loss')
      triggerText = inputNumber(roundToTick(side === 'buy' ? reference * 1.01 : reference * 0.99), decimals)
  }

  function selectSide(next: OrderSide) {
    if (side === next) return
    side = next
    review = null
    status = null
    seedPriceFields()
  }

  function changeType(event: Event) {
    typeKey = (event.currentTarget as HTMLSelectElement).value as TicketType
    // Never carry a flag over to an order type the engine does not model.
    postOnly = false
    timeInForce = 'GTC'
    review = null
    status = null
    seedPriceFields()
  }

  function setQty(value: string) {
    qtyText = value
    const size = parseAmount(value)
    const priceRef = estimate?.effectivePrice || referencePrice || 0
    if (!(size > 0) || !(priceRef > 0)) {
      quoteText = ''
      return
    }
    quoteText = inputNumber(size * priceRef, 2)
  }

  function setQuote(value: string) {
    quoteText = value
    const amount = parseAmount(value)
    const priceRef = estimate?.effectivePrice || referencePrice || 0
    if (!(amount > 0) || !(priceRef > 0)) return
    const size = amount / priceRef
    qtyText = inputNumber(snapshotInstrument ? roundQty(snapshotInstrument, size) : size, sizeDigits)
  }

  function applyPreset(percent: number) {
    const available = snapshot?.available ?? 0
    const priceRef = estimate?.effectivePrice || estimate?.price || referencePrice || 0
    if (!(available > 0) || !(priceRef > 0)) return
    const budget = available * (percent / 100)
    const raw = mode === 'spot' ? budget / priceRef : (budget * leverage) / priceRef
    if (!(raw > 0) || !Number.isFinite(raw)) return
    const size = snapshotInstrument ? roundQty(snapshotInstrument, raw) : raw
    qtyText = inputNumber(size, sizeDigits)
    quoteText = inputNumber(size * priceRef, 2)
    status = null
  }

  function useMax() {
    const max = estimate?.maxQty ?? 0
    if (!(max > 0)) return
    qtyText = inputNumber(max, sizeDigits)
    quoteText = inputNumber(max * (estimate?.effectivePrice || 0), 2)
  }

  function stepLeverage(delta: number) {
    leverageText = String(clamp(leverage + delta, 1, maxLeverage))
  }

  function reviewOrder() {
    if (blocking || !estimate || !instrument) return
    const entryPrice = estimate.effectivePrice > 0 ? estimate.effectivePrice : estimate.price
    const attachedTp = parseAmount(tpText)
    const attachedSl = parseAmount(slText)
    review = {
      side,
      type: mapped.type,
      role: mapped.role,
      label: ticketTypes.find((option) => option.value === typeKey)?.label ?? orderTypeLabel(mapped.type, mapped.role),
      qty,
      limitPrice: limitValue,
      triggerPrice: triggerValue,
      reduceOnly,
      postOnly: supportsPostOnly && postOnly,
      timeInForce: supportsTimeInForce ? timeInForce : 'GTC',
      leverage,
      price: entryPrice,
      fee: estimate.fee,
      feeRole: estimate.feeRole,
      margin: estimate.margin,
      notional: estimate.notional,
      attachedTp: attachedTp > 0 ? attachedTp : undefined,
      attachedSl: attachedSl > 0 ? attachedSl : undefined,
    }
    status = null
    onRequestChartLevel?.({ kind: 'entry', price: entryPrice })
    if (review.attachedTp) onRequestChartLevel?.({ kind: 'target', price: review.attachedTp })
    if (review.attachedSl) onRequestChartLevel?.({ kind: 'stop', price: review.attachedSl })
  }

  function protectiveNotes(order: ReviewOrder) {
    const current = instrument
    if (!current) return []
    const view = desk.positions().find((row) => row.position.instrument.key === current.key)
    if (!view) {
      return order.attachedTp || order.attachedSl
        ? ['Protective TP/SL are only attached once the entry has filled.']
        : []
    }
    const closeSide: OrderSide = view.position.side === 'long' ? 'sell' : 'buy'
    const notes: string[] = []
    const place = (trigger: number | undefined, role: OrderRole, label: string) => {
      if (!(trigger && trigger > 0)) return
      const result = desk.place({
        instrument: current,
        side: closeSide,
        type: 'stop-market',
        role,
        qty: view.position.qty,
        triggerPrice: trigger,
        reduceOnly: true,
        leverage: view.position.leverage,
        parentPositionId: view.position.id,
      })
      if (!result) notes.push(`${label} not placed: paper engine unavailable.`)
      else if (!result.ok) notes.push(`${label} not placed: ${result.error ?? 'rejected'}`)
      else notes.push(`${label} placed`)
    }
    place(order.attachedTp, 'take-profit', 'Take profit')
    place(order.attachedSl, 'stop-loss', 'Stop loss')
    return notes
  }

  function confirmOrder() {
    const order = review
    if (!order || !instrument) return
    review = null
    const result = desk.place({
      instrument,
      side: order.side,
      type: order.type,
      role: order.role,
      qty: order.qty,
      limitPrice: order.limitPrice,
      triggerPrice: order.triggerPrice,
      reduceOnly: order.reduceOnly,
      postOnly: order.postOnly,
      timeInForce: order.timeInForce,
      leverage: order.leverage,
    })
    if (!result) {
      status = { ok: false, text: 'The paper engine is not available for this account.' }
      return
    }
    if (!result.ok) {
      status = { ok: false, text: result.error ?? 'Order rejected by the simulation.' }
      return
    }
    const filled = result.order.status === 'filled'
    const fillPrice = filled
      ? result.order.avgFillPrice
      : result.order.limitPrice ?? result.order.triggerPrice ?? 0
    const headline = filled ? 'Paper order filled at' : 'Order resting at'
    const notes = order.reduceOnly ? [] : protectiveNotes(order)
    const modifiers = [
      order.postOnly ? 'post-only' : '',
      (order.type === 'limit' || order.type === 'stop-limit') && order.timeInForce === 'IOC'
        ? 'IOC'
        : '',
    ].filter(Boolean)
    status = {
      ok: true,
      text: `${headline} ${price(fillPrice, priceDecimals(instrument, fillPrice))}${
        modifiers.length ? ` · ${modifiers.join(' · ')}` : ''
      }${notes.length ? ` · ${notes.join(' · ')}` : ''}`,
    }
    qtyText = ''
    quoteText = ''
    tpText = ''
    slText = ''
  }

  function cancelReview() {
    review = null
  }
</script>

<section class="ticket" aria-label="Paper order ticket">
  <div class="sides" role="group" aria-label="Order side">
    <button
      type="button"
      class="side-btn buy"
      class:active={side === 'buy'}
      aria-pressed={side === 'buy'}
      aria-label="Buy"
      data-testid="paper-order-buy"
      onclick={() => selectSide('buy')}
    >
      Buy
    </button>
    <button
      type="button"
      class="side-btn sell"
      class:active={side === 'sell'}
      aria-pressed={side === 'sell'}
      aria-label="Sell"
      data-testid="paper-order-sell"
      onclick={() => selectSide('sell')}
    >
      Sell
    </button>
  </div>

  <div class="grid">
    <label class="field">
      <span>Order type</span>
      <select
        data-testid="paper-order-type"
        aria-label="Order type"
        value={typeKey}
        onchange={changeType}
      >
        {#each ticketTypes as option}
          <option value={option.value}>{option.label}</option>
        {/each}
      </select>
    </label>

    {#if needsLimit}
      <label class="field">
        <span>Limit price ({quote})</span>
        <input
          type="text"
          inputmode="decimal"
          data-testid="paper-order-price"
          aria-label="Limit price"
          value={priceText}
          oninput={(event) => (priceText = event.currentTarget.value)}
        />
      </label>
    {/if}

    {#if needsTrigger}
      <label class="field">
        <span>Trigger price ({quote})</span>
        <input
          type="text"
          inputmode="decimal"
          data-testid="paper-order-trigger"
          aria-label="Trigger price"
          value={triggerText}
          oninput={(event) => (triggerText = event.currentTarget.value)}
        />
      </label>
    {/if}
  </div>

  {#if supportsPostOnly || supportsTimeInForce}
    <div class="flags">
      {#if supportsPostOnly}
        <label class="check">
          <input
            type="checkbox"
            data-testid="paper-order-post-only"
            aria-label="Post only"
            aria-describedby={postOnlyHintId}
            checked={postOnly}
            onchange={(event) => (postOnly = event.currentTarget.checked)}
          />
          <span>Post only</span>
          <small id={postOnlyHintId}>Cancelled instead of taking liquidity.</small>
        </label>
      {/if}
      {#if supportsTimeInForce}
        <label class="field">
          <span>Time in force</span>
          <select
            data-testid="paper-order-tif"
            aria-label="Time in force"
            aria-describedby={timeInForceHintId}
            value={timeInForce}
            onchange={(event) => (timeInForce = event.currentTarget.value as TimeInForce)}
          >
            <option value="GTC">GTC</option>
            <option value="IOC">IOC</option>
          </select>
          <small id={timeInForceHintId}>
            {timeInForce === 'GTC'
              ? 'Rests until filled or cancelled.'
              : 'Cancels any unfilled remainder.'}
          </small>
        </label>
      {/if}
    </div>
  {/if}

  <div class="grid">
    <label class="field">
      <span>Quantity ({base})</span>
      <input
        type="text"
        inputmode="decimal"
        data-testid="paper-order-qty"
        aria-label={`Order quantity in ${base}`}
        value={qtyText}
        oninput={(event) => setQty(event.currentTarget.value)}
      />
    </label>
    <label class="field">
      <span>Size ({quote})</span>
      <input
        type="text"
        inputmode="decimal"
        aria-label={`Order size in ${quote}`}
        value={quoteText}
        oninput={(event) => setQuote(event.currentTarget.value)}
      />
    </label>
  </div>

  <div class="presets" role="group" aria-label="Size presets">
    {#each presets as percent}
      <button
        type="button"
        class="preset"
        data-testid="paper-size-preset"
        data-percent={percent}
        aria-label={`Use ${percent}% of available ${mode === 'spot' ? 'cash' : 'margin'}`}
        onclick={() => applyPreset(percent)}
      >
        {percent}%
      </button>
    {/each}
    <button type="button" class="preset" aria-label="Use maximum size" onclick={useMax}>Max</button>
  </div>

  {#if mode === 'perp'}
    <div class="leverage">
      <label class="field">
        <span>Leverage</span>
        <input
          type="text"
          inputmode="decimal"
          data-testid="paper-leverage"
          aria-label="Leverage"
          value={leverageText}
          oninput={(event) => (leverageText = event.currentTarget.value)}
        />
      </label>
      <div class="stepper" role="group" aria-label="Leverage stepper">
        <button type="button" aria-label="Decrease leverage" onclick={() => stepLeverage(-1)}>−</button>
        <button type="button" aria-label="Increase leverage" onclick={() => stepLeverage(1)}>+</button>
      </div>
      <small>Max {maxLeverage}× · isolated margin</small>
    </div>
  {/if}

  <label class="check">
    <input
      type="checkbox"
      data-testid="paper-reduce-only"
      aria-label="Reduce only"
      checked={reduceOnly}
      onchange={(event) => (reduceOnly = event.currentTarget.checked)}
    />
    Reduce only
    {#if reduceOnly}
      <small class:down={!canReduce}>
        {canReduce ? 'Closes the existing position only.' : 'No opposing position is open.'}
      </small>
    {/if}
  </label>

  <fieldset class="attached">
    <legend>Attached exits (optional)</legend>
    <div class="grid">
      <label class="field">
        <span>Take-profit trigger ({quote})</span>
        <input
          type="text"
          inputmode="decimal"
          aria-label="Attached take-profit trigger price"
          value={tpText}
          placeholder="none"
          oninput={(event) => (tpText = event.currentTarget.value)}
        />
      </label>
      <label class="field">
        <span>Stop-loss trigger ({quote})</span>
        <input
          type="text"
          inputmode="decimal"
          aria-label="Attached stop-loss trigger price"
          value={slText}
          placeholder="none"
          oninput={(event) => (slText = event.currentTarget.value)}
        />
      </label>
    </div>
    <small>Placed as reduce-only trigger orders only after the entry fills.</small>
  </fieldset>

  <dl class="estimate" data-testid="paper-order-estimate" aria-label="Order estimate">
    <div>
      <dt>Reference</dt>
      <dd>
        {price(estimate?.price ?? referencePrice ?? Number.NaN, decimals)}
        <small>{priceSourceLabel(estimate?.priceSource ?? 'last')}</small>
      </dd>
    </div>
    <div>
      <dt>Effective</dt>
      <dd>{price(estimate?.effectivePrice ?? Number.NaN, decimals)}</dd>
    </div>
    <div>
      <dt>Est. fee</dt>
      <dd>{money(estimate?.fee, currency, 4)} <small>{feeRoleLabel(estimate?.feeRole)}</small></dd>
    </div>
    <div>
      <dt>{mode === 'spot' ? 'Est. cost' : 'Est. margin'}</dt>
      <dd>{money(estimate?.margin, currency)}</dd>
    </div>
    <div>
      <dt>Notional</dt>
      <dd>{money(estimate?.notional, currency)}</dd>
    </div>
    <div>
      <dt>Max size</dt>
      <dd>
        {quantity(estimate?.maxQty, sizeDigits)} {base}
      </dd>
    </div>
    {#if mode === 'perp'}
      <div class="wide">
        <dt>Liquidation</dt>
        <dd>{price(estimate?.liquidationPrice ?? Number.NaN, decimals)}</dd>
      </div>
    {/if}
    {#if estimate?.error && estimate.error !== 'Enter a quantity.'}
      <div class="wide error">
        <dt>Estimate</dt>
        <dd>{estimate.error}</dd>
      </div>
    {/if}
  </dl>

  {#if review}
    <div class="review" role="group" aria-label="Order review">
      <strong>Review paper order</strong>
      <dl>
        <div>
          <dt>Side</dt>
          <dd class:up={review.side === 'buy'} class:down={review.side === 'sell'}>
            {review.side === 'buy' ? 'Buy' : 'Sell'}
          </dd>
        </div>
        <div>
          <dt>Type</dt>
          <dd>{review.label}</dd>
        </div>
        <div>
          <dt>Quantity</dt>
          <dd>{quantity(review.qty, sizeDigits)} {base}</dd>
        </div>
        <div>
          <dt>Price</dt>
          <dd>{price(review.price, decimals)}</dd>
        </div>
        <div>
          <dt>Est. fee</dt>
          <dd>{money(review.fee, currency, 4)} · {feeRoleLabel(review.feeRole)}</dd>
        </div>
        <div>
          <dt>{mode === 'spot' ? 'Est. cost' : 'Est. margin'}</dt>
          <dd>{money(review.margin, currency)}</dd>
        </div>
        {#if review.reduceOnly}
          <div>
            <dt>Reduce only</dt>
            <dd>Yes</dd>
          </div>
        {/if}
        {#if review.postOnly}
          <div>
            <dt>Post only</dt>
            <dd>Cancelled instead of taking liquidity</dd>
          </div>
        {/if}
        {#if review.type === 'limit' || review.type === 'stop-limit'}
          <div>
            <dt>Time in force</dt>
            <dd>
              {review.timeInForce === 'IOC'
                ? 'IOC · cancels unfilled remainder'
                : 'GTC · rests until cancelled'}
            </dd>
          </div>
        {/if}
        {#if review.attachedTp}
          <div>
            <dt>Attached TP</dt>
            <dd>{price(review.attachedTp, decimals)}</dd>
          </div>
        {/if}
        {#if review.attachedSl}
          <div>
            <dt>Attached SL</dt>
            <dd>{price(review.attachedSl, decimals)}</dd>
          </div>
        {/if}
      </dl>
      <div class="review-actions">
        <button
          type="button"
          class="confirm"
          data-testid="paper-order-confirm"
          aria-label="Confirm paper order"
          onclick={confirmOrder}
        >
          Confirm paper order
        </button>
        <button
          type="button"
          class="cancel"
          data-testid="paper-order-cancel"
          aria-label="Cancel paper order review"
          onclick={cancelReview}
        >
          Cancel
        </button>
      </div>
    </div>
  {:else}
    <button
      type="button"
      class="submit"
      data-testid="paper-order-review"
      aria-label="Review paper order"
      disabled={!!blocking}
      onclick={reviewOrder}
    >
      Review order
    </button>
    {#if blocking}
      <p class="hint" role="status">{blocking}</p>
    {/if}
  {/if}

  {#if status}
    <output
      class="status"
      class:up={status.ok}
      class:down={!status.ok}
      data-testid="paper-order-status"
    >
      {status.text}
    </output>
  {/if}

  {#if replay}
    <p class="note">Historical replay: orders only fill from replayed candles.</p>
  {/if}
</section>

<style>
  .ticket {
    container-type: inline-size;
    display: flex;
    flex-direction: column;
    gap: 7px;
    padding: 8px;
    font-size: 12px;
  }
  .sides {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 4px;
  }
  .side-btn {
    height: 30px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    font-size: 12px;
    font-weight: 600;
    color: var(--muted);
    background: transparent;
  }
  .side-btn.buy:hover:not(:disabled),
  .side-btn.buy.active {
    color: var(--up);
    border-color: var(--up);
    background: rgba(82, 206, 170, 0.12);
  }
  .side-btn.sell:hover:not(:disabled),
  .side-btn.sell.active {
    color: var(--down);
    border-color: var(--down);
    background: rgba(235, 132, 148, 0.12);
  }
  .grid {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 6px;
  }
  @container (min-width: 350px) {
    .grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }
  .field {
    display: grid;
    gap: 3px;
    min-width: 0;
  }
  .field span {
    color: var(--dim);
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.03em;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  input,
  select {
    width: 100%;
    min-height: 27px;
    padding: 2px 6px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    background: var(--bg);
    color: inherit;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }
  .presets {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .preset {
    flex: 1 1 auto;
    min-width: 40px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    padding: 3px 6px;
    font-size: 11px;
    color: var(--muted);
    font-variant-numeric: tabular-nums;
  }
  .preset:hover:not(:disabled) {
    border-color: var(--purple);
    color: var(--purple);
  }
  .leverage {
    display: flex;
    align-items: flex-end;
    gap: 6px;
  }
  .leverage .field {
    flex: 0 0 84px;
  }
  .leverage small {
    margin-inline-start: auto;
    color: var(--dim);
    font-size: 10px;
    padding-bottom: 6px;
    white-space: nowrap;
  }
  .stepper {
    display: inline-flex;
    gap: 3px;
    padding-bottom: 1px;
  }
  .stepper button {
    width: 27px;
    height: 27px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    color: var(--muted);
    font-size: 14px;
    line-height: 1;
  }
  .stepper button:hover:not(:disabled) {
    border-color: var(--purple);
    color: var(--purple);
  }
  .check {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--muted);
    font-size: 11px;
  }
  .check input[type='checkbox'] {
    flex: none;
    width: 13px;
    height: 13px;
    min-height: 0;
    margin: 0;
    padding: 0;
    accent-color: var(--purple);
  }
  .check small {
    color: var(--dim);
    font-size: 10px;
  }
  .flags {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .flags .check {
    flex-wrap: wrap;
    row-gap: 2px;
  }
  .flags .check small {
    flex: 1 0 100%;
    padding-inline-start: 19px;
    line-height: 1.35;
  }
  .flags .field small {
    color: var(--dim);
    font-size: 10px;
    line-height: 1.35;
  }
  @container (min-width: 350px) {
    .flags {
      flex-direction: row;
      align-items: flex-start;
      gap: 10px;
    }
    .flags .check {
      flex: 1 1 auto;
      align-content: flex-start;
    }
    .flags .field {
      flex: 0 0 132px;
    }
  }
  .attached {
    margin: 0;
    padding: 6px;
    border: 1px solid var(--edge);
    border-radius: 5px;
  }
  .attached legend {
    padding: 0 4px;
    color: var(--dim);
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.03em;
  }
  .attached small {
    display: block;
    margin-top: 5px;
    color: var(--dim);
    font-size: 10px;
  }
  .estimate {
    margin: 0;
    display: grid;
    gap: 1px;
    border: 1px solid var(--edge);
    border-radius: 5px;
    background: var(--edge);
    overflow: hidden;
  }
  .estimate > div {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
    padding: 4px 7px;
    background: var(--panel);
    font-variant-numeric: tabular-nums;
  }
  .estimate > div.wide {
    grid-column: 1 / -1;
  }
  .estimate dt {
    color: var(--dim);
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.03em;
    white-space: nowrap;
  }
  .estimate dd {
    margin: 0;
    text-align: right;
    white-space: nowrap;
  }
  .estimate dd small {
    color: var(--dim);
    font-size: 10px;
    margin-inline-start: 3px;
  }
  .estimate .error dd {
    color: var(--down);
    white-space: normal;
    text-align: right;
  }
  .submit {
    width: 100%;
    min-height: 34px;
    border: 1px solid rgba(182, 167, 255, 0.5);
    border-radius: 5px;
    background: var(--purple-bg);
    color: var(--purple);
    font-size: 12px;
    font-weight: 600;
  }
  .submit:hover:not(:disabled) {
    background: rgba(182, 167, 255, 0.2);
  }
  .hint {
    color: var(--muted);
    font-size: 11px;
    line-height: 1.4;
  }
  .review {
    display: flex;
    flex-direction: column;
    gap: 6px;
    border: 1px solid rgba(182, 167, 255, 0.5);
    border-radius: 5px;
    padding: 7px;
    background: rgba(41, 36, 55, 0.55);
  }
  .review > strong {
    font-size: 11px;
    font-weight: 600;
    color: var(--purple);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .review dl {
    margin: 0;
    display: grid;
    gap: 2px;
  }
  .review dl > div {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
    font-variant-numeric: tabular-nums;
  }
  .review dt {
    color: var(--muted);
    font-size: 11px;
  }
  .review dd {
    margin: 0;
    font-size: 11px;
  }
  .review-actions {
    display: flex;
    gap: 5px;
  }
  .confirm {
    flex: 1;
    min-height: 32px;
    border-radius: 4px;
    background: var(--purple);
    color: #17131f;
    font-size: 12px;
    font-weight: 650;
  }
  .confirm:hover:not(:disabled) {
    background: #c8bcff;
    color: #17131f;
  }
  .cancel {
    min-height: 32px;
    padding: 0 12px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    color: var(--muted);
    font-size: 12px;
  }
  .cancel:hover:not(:disabled) {
    border-color: var(--down);
    color: var(--down);
  }
  .status {
    display: block;
    padding: 6px 7px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    background: var(--layer);
    font-size: 11px;
    line-height: 1.45;
    text-align: left;
  }
  .status.up {
    border-color: rgba(82, 206, 170, 0.4);
  }
  .status.down {
    border-color: rgba(235, 132, 148, 0.4);
  }
  .note {
    color: var(--dim);
    font-size: 10px;
    line-height: 1.4;
  }
</style>
