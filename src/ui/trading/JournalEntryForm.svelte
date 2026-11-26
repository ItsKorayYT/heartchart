<script lang="ts">
  /**
   * Create or edit one journal trade.
   *
   * Creation goes through `newManualTrade` and editing through `applyEdit`, so
   * the library keeps notional/PnL derived fields consistent. A few fields the
   * `JournalEdit` contract does not carry (funding, leverage) are patched onto
   * the result explicitly; instrument identity and provenance stay immutable by
   * design, matching `applyEdit`.
   */
  import { onMount, untrack } from 'svelte'
  import { ArrowLeft, Camera, Check, Plus, Star, Trash, X } from '@lucide/svelte'
  import {
    applyEdit,
    deleteScreenshot,
    deriveJournalPnl,
    getScreenshot,
    isDataUrlWithinLimit,
    journalHoldMs,
    maxJournalRating,
    maxJournalTagLength,
    maxJournalTags,
    maxScreenshotBytes,
    newManualTrade,
    normaliseTags,
    putScreenshot,
  } from '../../lib/journal'
  import type { JournalEdit, JournalTrade } from '../../lib/journal/types'
  import type { PositionSide } from '../../lib/trading/types'
  import { duration, money, signedMoney } from './format'

  interface MarketChoice {
    key: string
    display: string
    exchange?: string
  }

  let {
    entry,
    markets = [],
    onsave,
    oncancel,
  }: {
    entry?: JournalTrade
    markets?: MarketChoice[]
    onsave: (trade: JournalTrade) => void
    oncancel: () => void
  } = $props()

  function pad(value: number) {
    return String(value).padStart(2, '0')
  }

  /** `datetime-local` value (local wall clock) for a unix-ms instant. */
  function localInputValue(ms: number | undefined) {
    if (ms === undefined || !Number.isFinite(ms) || ms < 0) return ''
    const date = new Date(ms)
    if (Number.isNaN(date.getTime())) return ''
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
  }

  /** Parses a `datetime-local` value as local wall clock into unix ms. */
  function localInputMs(text: string) {
    const value = text.trim()
    if (!value) return undefined
    const parsed = new Date(value).getTime()
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined
  }

  function numberText(value: number | undefined) {
    return value === undefined || !Number.isFinite(value) ? '' : String(value)
  }

  function numberValue(text: string) {
    const value = text.trim().replace(/,/g, '')
    if (!value) return undefined
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }

  function readDataUrl(file: File) {
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
      reader.onerror = () => reject(new Error('The screenshot could not be read.'))
      reader.readAsDataURL(file)
    })
  }

  // Initial form values are captured once on purpose: the form is keyed per
  // trade by the parent, so a new entry means a fresh component instance.
  const initialEntry = untrack(() => entry)
  const initialDerivedPnl = initialEntry
    ? deriveJournalPnl(
        initialEntry.direction,
        initialEntry.entryPrice,
        initialEntry.exitPrice,
        initialEntry.qty,
      )
    : 0
  const initialPnlOverride =
    initialEntry && Math.abs(initialEntry.pnl - initialDerivedPnl) > 1e-9
      ? String(initialEntry.pnl)
      : ''

  let instrument = $state(initialEntry?.instrumentDisplay ?? '')
  let marketKey = $state(initialEntry?.marketKey ?? '')
  let exchangeName = $state(initialEntry?.exchangeLabel ?? '')
  let direction = $state<PositionSide>(initialEntry?.direction === 'short' ? 'short' : 'long')
  let entryTimeText = $state(localInputValue(initialEntry?.entryTime ?? Date.now() - 3_600_000))
  let exitTimeText = $state(localInputValue(initialEntry?.exitTime ?? Date.now()))
  let entryPriceText = $state(numberText(initialEntry?.entryPrice))
  let exitPriceText = $state(numberText(initialEntry?.exitPrice))
  let qtyText = $state(numberText(initialEntry?.qty))
  let leverageText = $state(numberText(initialEntry?.leverage ?? 1))
  let feesText = $state(numberText(initialEntry?.fees ?? 0))
  let fundingText = $state(numberText(initialEntry?.funding ?? 0))
  let pnlText = $state(initialPnlOverride)
  let strategy = $state(initialEntry?.strategy ?? '')
  let notes = $state(initialEntry?.notes ?? '')
  let rating = $state<number | undefined>(initialEntry?.rating)
  let tags = $state<string[]>(initialEntry?.tags ? [...initialEntry.tags] : [])
  let tagInput = $state('')
  let tagError = $state('')
  let screenshotKey = $state(initialEntry?.screenshotKey ?? '')
  let screenshotPreview = $state('')
  let screenshotMissing = $state(false)
  let screenshotBusy = $state(false)
  let screenshotError = $state('')
  let saveError = $state('')
  /** Uploaded-this-session keys (deleted on cancel, adopted on save). */
  let stagedKeys: string[] = []
  /** Existing entry key marked for deletion once the edit is saved. */
  let removedKey = ''

  const editing = $derived(entry !== undefined)

  const parsed = $derived.by(() => ({
    entryTime: localInputMs(entryTimeText),
    exitTime: localInputMs(exitTimeText),
    entryPrice: numberValue(entryPriceText),
    exitPrice: numberValue(exitPriceText),
    qty: numberValue(qtyText),
    leverage: numberValue(leverageText),
    fees: numberValue(feesText),
    funding: numberValue(fundingText),
    pnl: numberValue(pnlText),
  }))

  const autoPnl = $derived(
    deriveJournalPnl(
      direction,
      parsed.entryPrice ?? 0,
      parsed.exitPrice ?? 0,
      parsed.qty ?? 0,
    ),
  )
  const notional = $derived((parsed.entryPrice ?? 0) * (parsed.qty ?? 0))
  const resolvedPnl = $derived(parsed.pnl !== undefined ? parsed.pnl : autoPnl)
  const holdMs = $derived(
    parsed.entryTime !== undefined && parsed.exitTime !== undefined
      ? journalHoldMs({ entryTime: parsed.entryTime, exitTime: parsed.exitTime })
      : undefined,
  )

  const errors = $derived.by(() => {
    const list: string[] = []
    if (!instrument.trim()) list.push('Instrument is required.')
    if (parsed.entryTime === undefined) list.push('A valid entry time is required.')
    if (parsed.exitTime === undefined) list.push('A valid exit time is required.')
    if (
      parsed.entryTime !== undefined &&
      parsed.exitTime !== undefined &&
      parsed.exitTime < parsed.entryTime
    )
      list.push('Exit time must be at or after the entry time.')
    if (!(parsed.entryPrice !== undefined && parsed.entryPrice > 0))
      list.push('Entry price must be greater than zero.')
    if (!(parsed.exitPrice !== undefined && parsed.exitPrice > 0))
      list.push('Exit price must be greater than zero.')
    if (!(parsed.qty !== undefined && parsed.qty > 0))
      list.push('Position size must be greater than zero.')
    if (leverageText.trim() && !(parsed.leverage !== undefined && parsed.leverage >= 1))
      list.push('Leverage must be a number of at least 1.')
    if (feesText.trim() && parsed.fees === undefined) list.push('Fees must be a finite number.')
    if (fundingText.trim() && parsed.funding === undefined)
      list.push('Funding must be a finite number.')
    if (pnlText.trim() && parsed.pnl === undefined)
      list.push('The PnL override must be a finite number.')
    return list
  })

  const valid = $derived(errors.length === 0)
  const exitBeforeEntry = $derived(
    parsed.entryTime !== undefined &&
      parsed.exitTime !== undefined &&
      parsed.exitTime < parsed.entryTime,
  )

  onMount(() => {
    if (entry?.screenshotKey) void loadPreview(entry.screenshotKey)
  })

  async function loadPreview(key: string) {
    screenshotBusy = true
    const value = await getScreenshot(key)
    screenshotBusy = false
    if (screenshotKey !== key) return
    if (value) {
      screenshotPreview = value
      screenshotMissing = false
    } else {
      screenshotMissing = true
    }
  }

  function matchInstrument(value: string) {
    instrument = value
    if (editing) return
    const match = markets.find(
      (market) => market.display.toLowerCase() === value.trim().toLowerCase(),
    )
    if (match) {
      marketKey = match.key
      if (match.exchange) exchangeName = match.exchange
    }
  }

  function matchMarketKey(value: string) {
    marketKey = value
    if (editing) return
    const match = markets.find((market) => market.key === value.trim())
    if (!match) return
    if (!instrument.trim() || markets.some((market) => market.display === instrument.trim()))
      instrument = match.display
    if (match.exchange) exchangeName = match.exchange
  }

  function addTag() {
    tagError = ''
    const next = normaliseTags([...tags, tagInput])
    if (next.length === tags.length) {
      tagError = 'That tag is already added.'
      return
    }
    tags = next
    tagInput = ''
  }

  function removeTag(tag: string) {
    tags = tags.filter((value) => value !== tag)
    tagError = ''
  }

  function onTagKeydown(event: KeyboardEvent) {
    if (event.key !== 'Enter') return
    event.preventDefault()
    addTag()
  }

  async function onScreenshotChange(event: Event) {
    const input = event.currentTarget as HTMLInputElement
    const file = input.files?.[0]
    input.value = ''
    screenshotError = ''
    if (!file) return
    if (!file.type.startsWith('image/')) {
      screenshotError = 'Choose an image file.'
      return
    }
    if (file.size > maxScreenshotBytes) {
      screenshotError = `Screenshot is larger than the ${maxScreenshotBytes / (1024 * 1024)} MB journal limit.`
      return
    }
    screenshotBusy = true
    try {
      const dataUrl = await readDataUrl(file)
      if (!isDataUrlWithinLimit(dataUrl)) {
        screenshotError = 'Screenshot is larger than the 2 MB journal limit.'
        return
      }
      const key = crypto.randomUUID()
      const stored = await putScreenshot(key, dataUrl)
      if (!stored) {
        screenshotError =
          'Screenshot storage is unavailable in this browser, so the image was not attached.'
        return
      }
      const previous = screenshotKey
      for (const staged of stagedKeys) void deleteScreenshot(staged)
      stagedKeys = [key]
      if (previous && previous !== key) {
        if (entry?.screenshotKey === previous) removedKey = previous
      }
      screenshotKey = key
      screenshotPreview = dataUrl
      screenshotMissing = false
    } catch (error) {
      screenshotError =
        error instanceof Error ? error.message : 'The screenshot could not be attached.'
    } finally {
      screenshotBusy = false
    }
  }

  function removeScreenshot() {
    const key = screenshotKey
    if (!key) return
    if (stagedKeys.includes(key)) {
      void deleteScreenshot(key)
      stagedKeys = stagedKeys.filter((staged) => staged !== key)
    }
    if (entry?.screenshotKey === key) removedKey = key
    screenshotKey = ''
    screenshotPreview = ''
    screenshotMissing = false
    screenshotError = ''
  }

  function discardStaged() {
    for (const staged of stagedKeys) void deleteScreenshot(staged)
    stagedKeys = []
  }

  function cancel() {
    discardStaged()
    oncancel()
  }

  function buildEdit(entryTrade: JournalTrade): JournalEdit {
    return {
      strategy: strategy.trim(),
      tags: [...tags],
      notes,
      // `NaN` is the documented "clear the rating" signal: applyEdit clamps it
      // to undefined and deletes the field.
      rating: rating ?? Number.NaN,
      screenshotKey,
      direction,
      entryTime: parsed.entryTime,
      exitTime: parsed.exitTime,
      entryPrice: parsed.entryPrice,
      exitPrice: parsed.exitPrice,
      qty: parsed.qty,
      fees: parsed.fees ?? 0,
      pnl: resolvedPnl,
    }
  }

  function createTrade() {
    const partial: Partial<JournalTrade> = {
      instrumentDisplay: instrument.trim(),
      direction,
      entryTime: parsed.entryTime,
      exitTime: parsed.exitTime,
      entryPrice: parsed.entryPrice,
      exitPrice: parsed.exitPrice,
      qty: parsed.qty,
      leverage: parsed.leverage,
      fees: parsed.fees ?? 0,
      funding: parsed.funding ?? 0,
      pnl: resolvedPnl,
      strategy: strategy.trim(),
      tags,
      notes,
    }
    if (marketKey.trim()) partial.marketKey = marketKey.trim()
    if (exchangeName.trim()) partial.exchangeLabel = exchangeName.trim()
    if (rating !== undefined) partial.rating = rating
    if (screenshotKey) partial.screenshotKey = screenshotKey
    return newManualTrade(partial)
  }

  function save() {
    if (!valid || parsed.entryTime === undefined || parsed.exitTime === undefined) {
      saveError = 'Fix the highlighted fields before saving.'
      return
    }
    saveError = ''
    if (entry) {
      const next = applyEdit(entry, buildEdit(entry))
      // `JournalEdit` has no funding/leverage slot; patch them explicitly so the
      // documented fields are editable without touching the library contract.
      if (parsed.funding !== undefined) next.funding = parsed.funding
      if (parsed.leverage !== undefined) next.leverage = Math.max(1, parsed.leverage)
      if (removedKey && removedKey !== next.screenshotKey) void deleteScreenshot(removedKey)
      for (const staged of stagedKeys) if (staged !== next.screenshotKey) void deleteScreenshot(staged)
      stagedKeys = []
      onsave(next)
      return
    }
    const trade = createTrade()
    for (const staged of stagedKeys) if (staged !== trade.screenshotKey) void deleteScreenshot(staged)
    stagedKeys = []
    onsave(trade)
  }
</script>

<form
  class="entry-form"
  aria-label={editing ? 'Edit journal trade' : 'New journal trade'}
  onsubmit={(event) => {
    event.preventDefault()
    save()
  }}
>
  <header class="form-head">
    <div class="form-title">
      <button type="button" class="back" aria-label="Back to journal" onclick={cancel}>
        <ArrowLeft size={14} />
      </button>
      <h3>{editing ? 'Edit trade' : 'New trade'}</h3>
      {#if entry}
        <span class="badge {entry.source}">{entry.source === 'manual' ? 'Manual' : entry.source === 'paper' ? 'Simulated (paper)' : 'Historical replay'}</span>
      {/if}
    </div>
    <div class="form-actions">
      <button type="button" onclick={cancel}>
        <X size={13} /> Cancel
      </button>
      <button type="submit" class="journal-primary" data-testid="journal-save" disabled={!valid}>
        <Check size={13} /> {editing ? 'Save changes' : 'Add trade'}
      </button>
    </div>
  </header>

  <div class="form-body">
    <section class="group" aria-label="Instrument fields">
      <h4>Instrument</h4>
      <div class="grid">
        <label class="field">
          <span>Instrument</span>
          <input
            type="text"
            required
            aria-label="Instrument"
            placeholder="BTC/USD"
            list="journal-instruments"
            value={instrument}
            disabled={editing}
            oninput={(event) => matchInstrument(event.currentTarget.value)}
          />
        </label>
        <label class="field">
          <span>Market key (optional)</span>
          <input
            type="text"
            aria-label="Market key"
            placeholder="hyperliquid:perp:BTC"
            list="journal-market-keys"
            value={marketKey}
            disabled={editing}
            oninput={(event) => matchMarketKey(event.currentTarget.value)}
          />
        </label>
        <label class="field">
          <span>Exchange label</span>
          <input
            type="text"
            aria-label="Exchange label"
            placeholder="Hyperliquid"
            value={exchangeName}
            disabled={editing}
            oninput={(event) => (exchangeName = event.currentTarget.value)}
          />
        </label>
        <label class="field">
          <span>Direction</span>
          <select
            aria-label="Direction"
            value={direction}
            onchange={(event) =>
              (direction = event.currentTarget.value === 'short' ? 'short' : 'long')}
          >
            <option value="long">Long</option>
            <option value="short">Short</option>
          </select>
        </label>
      </div>
      {#if editing}
        <p class="hint">
          Instrument identity and provenance are fixed after creation, so an edited import keeps
          its audit trail.
        </p>
      {/if}
      <datalist id="journal-instruments">
        {#each markets.slice(0, 400) as market (market.key)}
          <option value={market.display}>{market.exchange ?? ''}</option>
        {/each}
      </datalist>
      <datalist id="journal-market-keys">
        {#each markets.slice(0, 400) as market (market.key)}
          <option value={market.key}>{market.display}</option>
        {/each}
      </datalist>
    </section>

    <section class="group" aria-label="Timing fields">
      <h4>Timing</h4>
      <div class="grid">
        <label class="field">
          <span>Entry time (local)</span>
          <input type="datetime-local" aria-label="Entry time" bind:value={entryTimeText} />
        </label>
        <label class="field">
          <span>Exit time (local)</span>
          <input
            type="datetime-local"
            aria-label="Exit time"
            class:invalid={exitBeforeEntry}
            bind:value={exitTimeText}
          />
        </label>
      </div>
      {#if exitBeforeEntry}
        <p class="error" role="alert">Exit time must be at or after the entry time.</p>
      {:else if holdMs !== undefined}
        <p class="hint">Hold time {duration(holdMs)} · stored as UTC milliseconds</p>
      {/if}
    </section>

    <section class="group" aria-label="Price and size fields">
      <h4>Prices and size</h4>
      <div class="grid">
        <label class="field">
          <span>Entry price</span>
          <input
            type="text"
            inputmode="decimal"
            required
            aria-label="Entry price"
            placeholder="0.00"
            bind:value={entryPriceText}
          />
          {#if entryPriceText.trim() && !(parsed.entryPrice !== undefined && parsed.entryPrice > 0)}
            <small class="error">Enter a price above zero.</small>
          {/if}
        </label>
        <label class="field">
          <span>Exit price</span>
          <input
            type="text"
            inputmode="decimal"
            required
            aria-label="Exit price"
            placeholder="0.00"
            bind:value={exitPriceText}
          />
          {#if exitPriceText.trim() && !(parsed.exitPrice !== undefined && parsed.exitPrice > 0)}
            <small class="error">Enter a price above zero.</small>
          {/if}
        </label>
        <label class="field">
          <span>Position size (qty)</span>
          <input
            type="text"
            inputmode="decimal"
            required
            aria-label="Position size"
            placeholder="0.00"
            bind:value={qtyText}
          />
          {#if qtyText.trim() && !(parsed.qty !== undefined && parsed.qty > 0)}
            <small class="error">Quantity must be greater than zero.</small>
          {/if}
        </label>
        <label class="field">
          <span>Leverage</span>
          <input type="text" inputmode="decimal" aria-label="Leverage" bind:value={leverageText} />
          {#if leverageText.trim() && !(parsed.leverage !== undefined && parsed.leverage >= 1)}
            <small class="error">Leverage must be at least 1.</small>
          {/if}
        </label>
        <label class="field">
          <span>Fees</span>
          <input type="text" inputmode="decimal" aria-label="Fees" bind:value={feesText} />
          {#if feesText.trim() && parsed.fees === undefined}
            <small class="error">Fees must be a number.</small>
          {/if}
        </label>
        <label class="field">
          <span>Funding</span>
          <input type="text" inputmode="decimal" aria-label="Funding" bind:value={fundingText} />
          {#if fundingText.trim() && parsed.funding === undefined}
            <small class="error">Funding must be a number.</small>
          {/if}
        </label>
        <label class="field override">
          <span>PnL (auto-derived)</span>
          <input
            type="text"
            inputmode="decimal"
            aria-label="PnL override"
            placeholder={`Auto ${signedMoney(autoPnl, '')}`}
            bind:value={pnlText}
          />
          {#if pnlText.trim() && parsed.pnl === undefined}
            <small class="error">PnL must be a number.</small>
          {/if}
        </label>
        <div class="derived" aria-label="Derived values">
          <span>Notional <b>{money(notional, '')}</b></span>
          <span>PnL <b class:up={resolvedPnl > 0} class:down={resolvedPnl < 0}>{signedMoney(resolvedPnl, '')}</b></span>
          {#if pnlText.trim()}
            <button type="button" class="link" onclick={() => (pnlText = '')}>
              Use derived PnL
            </button>
          {/if}
          <small>Notional = entry price × qty. Leave PnL blank to derive it from the price move.</small>
        </div>
      </div>
    </section>

    <section class="group" aria-label="Review fields">
      <h4>Review</h4>
      <div class="grid">
        <label class="field">
          <span>Strategy</span>
          <input
            type="text"
            aria-label="Strategy"
            placeholder="EMA crossover"
            bind:value={strategy}
          />
        </label>
        <div class="field">
          <span>Rating</span>
          <div class="rating" data-testid="journal-rating" role="group" aria-label="Trade rating">
            {#each Array.from({ length: maxJournalRating }, (_, index) => index + 1) as star}
              <button
                type="button"
                class:active={rating !== undefined && rating >= star}
                aria-pressed={rating === star}
                aria-label={`Rate ${star} of ${maxJournalRating}`}
                data-testid={`journal-rating-${star}`}
                onclick={() => (rating = rating === star ? undefined : star)}
              >
                <Star size={15} fill={rating !== undefined && rating >= star ? 'currentColor' : 'none'} />
              </button>
            {/each}
            {#if rating !== undefined}
              <span class="rating-value">{rating}/{maxJournalRating}</span>
              <button type="button" class="link" onclick={() => (rating = undefined)}>Clear</button>
            {/if}
          </div>
        </div>
      </div>

      <div class="field tags-field">
        <span>Tags</span>
        <div class="tags-editor" data-testid="journal-tags">
          <div class="tag-list">
            {#each tags as tag (tag)}
              <span class="tag">
                {tag}
                <button type="button" aria-label={`Remove tag ${tag}`} onclick={() => removeTag(tag)}>
                  <X size={10} />
                </button>
              </span>
            {/each}
            {#if !tags.length}<small class="hint">No tags yet.</small>{/if}
          </div>
          <div class="tag-add">
            <input
              type="text"
              aria-label="Add tag"
              placeholder="Add tag"
              maxlength={maxJournalTagLength}
              bind:value={tagInput}
              onkeydown={onTagKeydown}
            />
            <button
              type="button"
              aria-label="Add tag"
              disabled={!tagInput.trim() || tags.length >= maxJournalTags}
              onclick={addTag}
            >
              <Plus size={12} /> Add
            </button>
          </div>
          {#if tagError}<small class="error" role="alert">{tagError}</small>{/if}
          <small class="hint">
            {tags.length}/{maxJournalTags} tags · stored lowercase, up to {maxJournalTagLength}
            characters
          </small>
        </div>
      </div>

      <label class="field">
        <span>Notes</span>
        <textarea aria-label="Notes" rows="3" bind:value={notes}></textarea>
      </label>

      <div class="field screenshot-field">
        <span>Screenshot</span>
        <div class="screenshot">
          <label class="upload">
            <Camera size={14} /> Attach image
            <input
              type="file"
              accept="image/*"
              data-testid="journal-screenshot"
              onchange={(event) => void onScreenshotChange(event)}
            />
          </label>
          {#if screenshotBusy}
            <small class="hint" role="status">Processing screenshot…</small>
          {:else if screenshotPreview}
            <figure class="shot">
              <img src={screenshotPreview} alt="Trade screenshot preview" />
              <button type="button" class="link danger" onclick={removeScreenshot}>
                <Trash size={12} /> Remove screenshot
              </button>
            </figure>
          {:else if screenshotMissing}
            <small class="error">
              This screenshot could not be loaded from this browser's storage.
            </small>
            <button type="button" class="link danger" onclick={removeScreenshot}>
              Remove reference
            </button>
          {:else if screenshotKey}
            <small class="hint" role="status">Loading screenshot…</small>
          {/if}
          {#if screenshotError}<small class="error" role="alert">{screenshotError}</small>{/if}
          <small class="hint">
            Screenshots stay in this browser's IndexedDB (max{' '}
            {maxScreenshotBytes / (1024 * 1024)} MB) and are exported only when you opt in.
          </small>
        </div>
      </div>
    </section>

    {#if errors.length}
      <ul class="error-list" role="alert" aria-label="Validation errors">
        {#each errors as message (message)}
          <li>{message}</li>
        {/each}
      </ul>
    {/if}
    {#if saveError}<p class="error" role="alert">{saveError}</p>{/if}
  </div>

  <footer class="form-foot">
    <span class="hint">Save is disabled while the form is invalid.</span>
    <button type="submit" class="journal-primary" disabled={!valid}>
      <Check size={13} /> {editing ? 'Save changes' : 'Add trade'}
    </button>
  </footer>
</form>

<style>
  .entry-form {
    display: flex;
    flex-direction: column;
    min-height: 0;
    flex: 1;
    font-size: 12px;
  }
  .form-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 12px;
    border-block-end: 1px solid var(--edge);
    background: var(--panel);
    flex: none;
  }
  .form-title {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  h3 {
    font-size: 13px;
    font-weight: 600;
  }
  h4 {
    font-size: 10px;
    font-weight: 600;
    color: var(--dim);
    text-transform: uppercase;
    letter-spacing: 0.04em;
    margin-block-end: 5px;
  }
  .back {
    display: inline-flex;
    align-items: center;
    padding: 4px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    color: var(--muted);
  }
  .back:hover {
    color: var(--purple);
    border-color: var(--purple);
  }
  .form-actions {
    display: inline-flex;
    gap: 5px;
    flex-wrap: wrap;
  }
  button {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-height: 27px;
    padding: 3px 8px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    color: var(--muted);
    font-size: 11px;
  }
  button:hover:not(:disabled) {
    color: var(--purple);
    border-color: var(--purple);
  }
  button.journal-primary {
    border-color: rgba(182, 167, 255, 0.5);
    background: var(--purple-bg);
    color: var(--purple);
    font-weight: 600;
  }
  button.link {
    min-height: 0;
    padding: 0;
    border: 0;
    color: var(--purple);
    font-size: 10px;
  }
  button.link.danger {
    color: var(--down);
  }
  .form-body {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding: 10px 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .group {
    border: 1px solid var(--edge);
    border-radius: 5px;
    padding: 8px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
    gap: 7px;
  }
  .field {
    display: grid;
    gap: 3px;
    min-width: 0;
    align-content: start;
  }
  .field > span {
    color: var(--dim);
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.03em;
  }
  input,
  select,
  textarea {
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
  textarea {
    resize: vertical;
    min-height: 58px;
    line-height: 1.45;
  }
  input:disabled,
  select:disabled {
    opacity: 0.62;
    background: var(--panel);
  }
  input.invalid {
    border-color: var(--down);
  }
  .tags-field {
    gap: 4px;
  }
  .tags-editor {
    display: flex;
    flex-direction: column;
    gap: 4px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    padding: 5px;
    background: var(--bg);
  }
  .tag-list {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    min-height: 20px;
    align-items: center;
  }
  .tag {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 0 3px 0 5px;
    border: 1px solid var(--edge);
    border-radius: 3px;
    background: var(--layer);
    color: var(--muted);
    font-size: 10px;
  }
  .tag button {
    min-height: 0;
    padding: 1px;
    border: 0;
    color: var(--dim);
  }
  .tag button:hover {
    color: var(--down);
  }
  .tag-add {
    display: flex;
    gap: 4px;
  }
  .tag-add input {
    flex: 1;
    min-width: 0;
  }
  .rating {
    display: flex;
    align-items: center;
    gap: 2px;
    flex-wrap: wrap;
    min-height: 27px;
  }
  .rating button {
    min-height: 0;
    padding: 2px;
    border: 0;
    color: var(--dim);
  }
  .rating button.active {
    color: var(--purple);
  }
  .rating button:hover {
    color: var(--purple);
    background: transparent;
  }
  .rating-value {
    color: var(--muted);
    font-size: 10px;
    font-variant-numeric: tabular-nums;
  }
  .derived {
    display: flex;
    flex-direction: column;
    gap: 3px;
    align-content: start;
    justify-content: center;
    padding: 5px 7px;
    border: 1px dashed var(--edge);
    border-radius: 4px;
    color: var(--muted);
    font-size: 11px;
  }
  .derived span {
    display: inline-flex;
    gap: 5px;
  }
  .derived b {
    font-variant-numeric: tabular-nums;
  }
  .derived small {
    color: var(--dim);
    font-size: 10px;
    line-height: 1.4;
  }
  .upload {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    align-self: flex-start;
    min-height: 27px;
    padding: 3px 8px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    color: var(--muted);
    font-size: 11px;
    cursor: pointer;
  }
  .upload:hover {
    color: var(--purple);
    border-color: var(--purple);
  }
  .upload input {
    position: absolute;
    inline-size: 1px;
    block-size: 1px;
    opacity: 0;
    pointer-events: none;
  }
  .screenshot {
    display: flex;
    flex-direction: column;
    gap: 5px;
    align-items: flex-start;
  }
  .shot {
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
    align-items: flex-start;
  }
  .shot img {
    max-width: min(100%, 360px);
    max-height: 220px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    object-fit: contain;
  }
  .badge {
    font-size: 9px;
    border-radius: 3px;
    padding: 1px 4px;
    border: 1px solid var(--edge);
    color: var(--muted);
    white-space: nowrap;
  }
  .badge.manual {
    color: var(--purple);
    border-color: rgba(182, 167, 255, 0.45);
  }
  .badge.paper {
    color: var(--up);
    border-color: color-mix(in srgb, var(--up) 45%, transparent);
  }
  .badge.replay {
    color: #8fb8ff;
    border-color: rgba(143, 184, 255, 0.45);
  }
  .hint {
    color: var(--dim);
    font-size: 10px;
    line-height: 1.45;
  }
  .error {
    color: var(--down);
    font-size: 10px;
  }
  .error-list {
    margin: 0;
    padding: 6px 8px 6px 22px;
    border: 1px solid color-mix(in srgb, var(--down) 45%, transparent);
    border-radius: 4px;
    background: color-mix(in srgb, var(--down) 7%, transparent);
    color: var(--down);
    font-size: 11px;
    line-height: 1.5;
  }
  .form-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
    padding: 8px 12px;
    border-block-start: 1px solid var(--edge);
    background: var(--panel);
    flex: none;
  }
  .up {
    color: var(--up);
  }
  .down {
    color: var(--down);
  }
  @media (max-width: 520px) {
    .form-head,
    .form-foot {
      padding: 7px 9px;
    }
    .form-body {
      padding: 8px 9px;
    }
    .form-actions button {
      min-height: 32px;
    }
  }
</style>
