<script lang="ts">
  import { Check, Pencil, RotateCcw, Trash, X } from '@lucide/svelte'
  import { accountCurrencies, defaultTradingConfig } from '../../lib/trading/types'
  import type {
    AccountCurrency,
    AccountMode,
    PaperAccount,
    PriceSource,
    TradingConfig,
  } from '../../lib/trading/types'
  import type { TradingDesk } from '../../lib/trading/desk.svelte'
  import { money } from './format'

  let { desk }: { desk: TradingDesk } = $props()

  interface ConfigDraft {
    maker: string
    taker: string
    slippage: string
    mmr: string
    leverage: string
    slippageEnabled: boolean
    priceSource: PriceSource
  }

  const accounts = $derived.by(() => {
    void desk.revision
    return desk.accounts
  })
  const active = $derived.by(() => {
    void desk.revision
    return desk.activeAccount()
  })
  const liveAccounts = $derived(accounts.filter((account) => account.kind === 'live'))
  const replayAccounts = $derived(accounts.filter((account) => account.kind === 'replay'))

  let name = $state('')
  let mode = $state<AccountMode>('perp')
  let createCurrency = $state<AccountCurrency>('USDT')
  let startingBalance = $state('10000')
  let makerFee = $state('2')
  let takerFee = $state('5')
  let slippage = $state('5')
  let slippageOn = $state(true)
  let createError = $state('')
  let createNote = $state('')
  let listNote = $state('')

  let renaming = $state('')
  let renameText = $state('')
  let deleting = $state('')
  let resetting = $state('')

  let configDraft = $state<ConfigDraft | null>(null)
  let settingsNote = $state('')

  const configView = $derived.by(() => {
    const base = active?.state.config ?? defaultTradingConfig
    const draft = configDraft
    return {
      maker: draft?.maker ?? String(base.makerFeeBps),
      taker: draft?.taker ?? String(base.takerFeeBps),
      slippage: draft?.slippage ?? String(base.slippageBps),
      mmr: draft?.mmr ?? String(base.maintenanceMarginRate),
      leverage: draft?.leverage ?? String(base.defaultLeverage),
      slippageEnabled: draft?.slippageEnabled ?? base.slippageEnabled,
      priceSource: draft?.priceSource ?? base.priceSource,
    }
  })

  let draftFor = ''
  $effect(() => {
    const id = desk.activeId
    if (id !== draftFor) {
      draftFor = id
      configDraft = null
      settingsNote = ''
    }
  })

  function clamp(value: number, min: number, max: number) {
    return Math.min(max, Math.max(min, value))
  }

  function parseAmount(value: string) {
    if (!value.trim()) return 0
    const parsed = Number(value.replace(/,/g, ''))
    return Number.isFinite(parsed) ? parsed : 0
  }

  function equityFor(account: PaperAccount) {
    return desk.snapshot(account.id)?.equity
  }

  function createAccount() {
    const balance = parseAmount(startingBalance)
    if (!(balance > 0)) {
      createError = 'Starting balance must be greater than zero.'
      return
    }
    const created = desk.createAccount({
      name: name.trim() || undefined,
      mode,
      currency: createCurrency,
      startingBalance: balance,
      config: {
        makerFeeBps: clamp(parseAmount(makerFee), 0, 1000),
        takerFeeBps: clamp(parseAmount(takerFee), 0, 1000),
        slippageBps: clamp(parseAmount(slippage), 0, 5000),
        slippageEnabled: slippageOn,
      },
      kind: 'live',
    })
    createError = ''
    createNote = `Created ${created.name} with ${money(created.startingBalance, created.currency)}.`
    name = ''
  }

  function startRename(account: PaperAccount) {
    renaming = account.id
    renameText = account.name
    deleting = ''
    resetting = ''
  }

  function saveRename() {
    if (!renaming) return
    if (!desk.renameAccount(renaming, renameText)) {
      listNote = 'Account name cannot be empty.'
      return
    }
    renaming = ''
    listNote = 'Account renamed.'
  }

  function confirmDelete(account: PaperAccount) {
    const label = account.name
    desk.removeAccount(account.id)
    deleting = ''
    listNote = `Deleted ${label}.`
  }

  function confirmReset(account: PaperAccount) {
    const label = account.name
    const balance = account.startingBalance
    const currency = account.currency
    if (!desk.resetAccount(account.id)) {
      listNote = 'Could not reset that account.'
      return
    }
    resetting = ''
    listNote = `Reset ${label} to ${money(balance, currency)} with no simulated history.`
  }

  function patchDraft(patch: Partial<ConfigDraft>) {
    configDraft = { ...configView, ...patch }
  }

  function applySettings() {
    const current = active
    if (!current) return
    const patch: Partial<TradingConfig> = {
      makerFeeBps: clamp(parseAmount(configView.maker), 0, 1000),
      takerFeeBps: clamp(parseAmount(configView.taker), 0, 1000),
      slippageBps: clamp(parseAmount(configView.slippage), 0, 5000),
      slippageEnabled: configView.slippageEnabled,
      priceSource: configView.priceSource,
    }
    if (current.mode === 'perp') {
      patch.maintenanceMarginRate = clamp(parseAmount(configView.mmr), 0, 0.5)
      patch.defaultLeverage = clamp(parseAmount(configView.leverage), 1, 125)
    }
    if (!desk.updateConfig(current.id, patch)) {
      settingsNote = 'Could not update the simulation settings.'
      return
    }
    configDraft = null
    settingsNote = 'Simulation settings saved.'
  }
</script>

<section class="manager" aria-label="Paper accounts">
  <section class="block" aria-label="Account list">
    <h3>Live accounts</h3>
    {#each liveAccounts as account (account.id)}
      <div class="account" class:active={account.id === desk.activeId}>
        <button
          type="button"
          class="pick"
          aria-pressed={account.id === desk.activeId}
          aria-label={`Select account ${account.name}`}
          onclick={() => desk.selectAccount(account.id)}
        >
          <span class="account-name">{account.name}</span>
          <span class="account-meta">
            {account.mode === 'perp' ? 'Perpetual' : 'Spot'} · {account.currency} · start
            {money(account.startingBalance, account.currency)}
          </span>
          <span class="account-equity">
            {money(equityFor(account), account.currency)}
          </span>
        </button>
        <div class="row-actions">
          <button
            type="button"
            aria-label={`Rename ${account.name}`}
            title="Rename account"
            onclick={() => startRename(account)}
          >
            <Pencil size={13} />
          </button>
          <button
            type="button"
            data-testid="paper-account-reset"
            aria-label={`Reset ${account.name}`}
            title="Reset simulated account"
            onclick={() => {
              resetting = account.id
              deleting = ''
            }}
          >
            <RotateCcw size={13} />
          </button>
          <button
            type="button"
            class="danger"
            data-testid="paper-account-delete"
            aria-label={`Delete ${account.name}`}
            title="Delete simulated account"
            onclick={() => {
              deleting = account.id
              resetting = ''
            }}
          >
            <Trash size={13} />
          </button>
        </div>

        {#if renaming === account.id}
          <div class="inline-form" role="group" aria-label={`Rename ${account.name}`}>
            <input
              type="text"
              aria-label="New account name"
              value={renameText}
              oninput={(event) => (renameText = event.currentTarget.value)}
              onkeydown={(event) => {
                if (event.key === 'Enter') saveRename()
                if (event.key === 'Escape') renaming = ''
              }}
            />
            <button type="button" aria-label="Save account name" onclick={saveRename}>
              <Check size={13} /> Save
            </button>
            <button type="button" aria-label="Cancel rename" onclick={() => (renaming = '')}>
              <X size={13} /> Cancel
            </button>
          </div>
        {/if}

        {#if deleting === account.id}
          <div class="confirm" role="alertdialog" aria-label="Confirm account deletion">
            <p>
              Delete {account.name} and its simulated history? This cannot be undone.
            </p>
            <div class="confirm-actions">
              <button
                type="button"
                class="danger-solid"
                data-testid="paper-account-delete-confirm"
                aria-label={`Confirm delete ${account.name}`}
                onclick={() => confirmDelete(account)}
              >
                Confirm delete
              </button>
              <button type="button" aria-label="Cancel delete" onclick={() => (deleting = '')}>
                Cancel
              </button>
            </div>
          </div>
        {/if}

        {#if resetting === account.id}
          <div class="confirm" role="alertdialog" aria-label="Confirm account reset">
            <p>
              Reset to {money(account.startingBalance, account.currency)}? This permanently deletes
              this account's simulated history.
            </p>
            <div class="confirm-actions">
              <button
                type="button"
                class="danger-solid"
                data-testid="paper-account-reset-confirm"
                aria-label={`Confirm reset ${account.name}`}
                onclick={() => confirmReset(account)}
              >
                Confirm reset
              </button>
              <button type="button" aria-label="Cancel reset" onclick={() => (resetting = '')}>
                Cancel
              </button>
            </div>
          </div>
        {/if}
      </div>
    {:else}
      <p class="empty-text">No live paper accounts yet.</p>
    {/each}

    <h3>Replay practice</h3>
    {#each replayAccounts as account (account.id)}
      <div class="account" class:active={account.id === desk.activeId}>
        <button
          type="button"
          class="pick"
          aria-pressed={account.id === desk.activeId}
          aria-label={`Select replay account ${account.name}`}
          onclick={() => desk.selectAccount(account.id)}
        >
          <span class="account-name">
            {account.name}
            <em class="tag">Replay</em>
          </span>
          <span class="account-meta">
            {account.mode === 'perp' ? 'Perpetual' : 'Spot'} · {account.currency} · start
            {money(account.startingBalance, account.currency)}
          </span>
          <span class="account-equity">
            {money(equityFor(account), account.currency)}
          </span>
        </button>
        <div class="row-actions">
          <button
            type="button"
            aria-label={`Rename ${account.name}`}
            title="Rename account"
            onclick={() => startRename(account)}
          >
            <Pencil size={13} />
          </button>
          <button
            type="button"
            data-testid="paper-account-reset"
            aria-label={`Reset ${account.name}`}
            title="Reset simulated account"
            onclick={() => {
              resetting = account.id
              deleting = ''
            }}
          >
            <RotateCcw size={13} />
          </button>
          <button
            type="button"
            class="danger"
            data-testid="paper-account-delete"
            aria-label={`Delete ${account.name}`}
            title="Delete simulated account"
            onclick={() => {
              deleting = account.id
              resetting = ''
            }}
          >
            <Trash size={13} />
          </button>
        </div>
        {#if renaming === account.id}
          <div class="inline-form" role="group" aria-label={`Rename ${account.name}`}>
            <input
              type="text"
              aria-label="New account name"
              value={renameText}
              oninput={(event) => (renameText = event.currentTarget.value)}
              onkeydown={(event) => {
                if (event.key === 'Enter') saveRename()
                if (event.key === 'Escape') renaming = ''
              }}
            />
            <button type="button" aria-label="Save account name" onclick={saveRename}>
              <Check size={13} /> Save
            </button>
            <button type="button" aria-label="Cancel rename" onclick={() => (renaming = '')}>
              <X size={13} /> Cancel
            </button>
          </div>
        {/if}
        {#if deleting === account.id}
          <div class="confirm" role="alertdialog" aria-label="Confirm account deletion">
            <p>
              Delete {account.name} and its simulated history? This cannot be undone.
            </p>
            <div class="confirm-actions">
              <button
                type="button"
                class="danger-solid"
                data-testid="paper-account-delete-confirm"
                aria-label={`Confirm delete ${account.name}`}
                onclick={() => confirmDelete(account)}
              >
                Confirm delete
              </button>
              <button type="button" aria-label="Cancel delete" onclick={() => (deleting = '')}>
                Cancel
              </button>
            </div>
          </div>
        {/if}
        {#if resetting === account.id}
          <div class="confirm" role="alertdialog" aria-label="Confirm account reset">
            <p>
              Reset to {money(account.startingBalance, account.currency)}? This permanently deletes
              this account's simulated history.
            </p>
            <div class="confirm-actions">
              <button
                type="button"
                class="danger-solid"
                data-testid="paper-account-reset-confirm"
                aria-label={`Confirm reset ${account.name}`}
                onclick={() => confirmReset(account)}
              >
                Confirm reset
              </button>
              <button type="button" aria-label="Cancel reset" onclick={() => (resetting = '')}>
                Cancel
              </button>
            </div>
          </div>
        {/if}
      </div>
    {:else}
      <p class="empty-text">No replay practice accounts. Start a replay to create one.</p>
    {/each}
    {#if listNote}<p class="note" role="status">{listNote}</p>{/if}
  </section>

  <form
    class="block"
    aria-label="Create paper account"
    onsubmit={(event) => {
      event.preventDefault()
      createAccount()
    }}
  >
    <h3>New account</h3>
    <div class="form-grid">
      <label class="field">
        <span>Name</span>
        <input
          type="text"
          data-testid="paper-account-name"
          aria-label="New account name"
          placeholder="Momentum practice"
          value={name}
          oninput={(event) => (name = event.currentTarget.value)}
        />
      </label>
      <label class="field">
        <span>Mode</span>
        <select
          aria-label="New account mode"
          value={mode}
          onchange={(event) => (mode = event.currentTarget.value as AccountMode)}
        >
          <option value="perp">Perpetual</option>
          <option value="spot">Spot</option>
        </select>
      </label>
      <label class="field">
        <span>Currency</span>
        <select
          aria-label="New account currency"
          value={createCurrency}
          onchange={(event) => (createCurrency = event.currentTarget.value as AccountCurrency)}
        >
          {#each accountCurrencies as option}
            <option value={option}>{option}</option>
          {/each}
        </select>
      </label>
      <label class="field">
        <span>Starting balance</span>
        <input
          type="text"
          inputmode="decimal"
          aria-label="New account starting balance"
          value={startingBalance}
          oninput={(event) => (startingBalance = event.currentTarget.value)}
        />
      </label>
      <label class="field">
        <span>Maker fee (bps)</span>
        <input
          type="text"
          inputmode="decimal"
          aria-label="New account maker fee in basis points"
          value={makerFee}
          oninput={(event) => (makerFee = event.currentTarget.value)}
        />
      </label>
      <label class="field">
        <span>Taker fee (bps)</span>
        <input
          type="text"
          inputmode="decimal"
          aria-label="New account taker fee in basis points"
          value={takerFee}
          oninput={(event) => (takerFee = event.currentTarget.value)}
        />
      </label>
      <label class="field">
        <span>Slippage (bps)</span>
        <input
          type="text"
          inputmode="decimal"
          aria-label="New account slippage in basis points"
          value={slippage}
          oninput={(event) => (slippage = event.currentTarget.value)}
        />
      </label>
      <label class="check">
        <input
          type="checkbox"
          aria-label="Apply slippage assumption"
          checked={slippageOn}
          onchange={(event) => (slippageOn = event.currentTarget.checked)}
        />
        Apply slippage
      </label>
    </div>
    {#if createError}<p class="error" role="alert">{createError}</p>{/if}
    {#if !(parseAmount(startingBalance) > 0)}
      <p class="note">Starting balance must be greater than zero.</p>
    {/if}
    <button
      type="submit"
      class="primary"
      data-testid="paper-account-create"
      disabled={!(parseAmount(startingBalance) > 0)}
    >
      Create account
    </button>
    {#if createNote}<p class="note" role="status">{createNote}</p>{/if}
  </form>

  <section class="block" aria-label="Simulation settings">
    <h3>
      Simulation settings
      {#if active}<small>{active.name}</small>{/if}
    </h3>
    <p class="note">
      Simulation assumptions only — no orders, fees or funding are ever sent to an exchange.
    </p>
    {#if active}
      <div class="form-grid">
        <label class="field">
          <span>Maker fee (bps)</span>
          <input
            type="text"
            inputmode="decimal"
            aria-label="Maker fee in basis points"
            value={configView.maker}
            oninput={(event) => patchDraft({ maker: event.currentTarget.value })}
          />
        </label>
        <label class="field">
          <span>Taker fee (bps)</span>
          <input
            type="text"
            inputmode="decimal"
            aria-label="Taker fee in basis points"
            value={configView.taker}
            oninput={(event) => patchDraft({ taker: event.currentTarget.value })}
          />
        </label>
        <label class="field">
          <span>Slippage (bps)</span>
          <input
            type="text"
            inputmode="decimal"
            aria-label="Slippage in basis points"
            value={configView.slippage}
            oninput={(event) => patchDraft({ slippage: event.currentTarget.value })}
          />
        </label>
        <label class="check">
          <input
            type="checkbox"
            aria-label="Apply slippage assumption"
            checked={configView.slippageEnabled}
            onchange={(event) => patchDraft({ slippageEnabled: event.currentTarget.checked })}
          />
          Apply slippage
        </label>
        {#if active.mode === 'perp'}
          <label class="field">
            <span>Maintenance margin rate</span>
            <input
              type="text"
              inputmode="decimal"
              aria-label="Maintenance margin rate"
              value={configView.mmr}
              oninput={(event) => patchDraft({ mmr: event.currentTarget.value })}
            />
          </label>
          <label class="field">
            <span>Default leverage</span>
            <input
              type="text"
              inputmode="decimal"
              aria-label="Default leverage"
              value={configView.leverage}
              oninput={(event) => patchDraft({ leverage: event.currentTarget.value })}
            />
          </label>
        {/if}
        <label class="field">
          <span>Display price source</span>
          <select
            aria-label="Display price source"
            title="Valuation and labels only. Execution always uses the last trade price; limit orders never fill worse than their limit, so this setting cannot change a simulated fill."
            value={configView.priceSource}
            onchange={(event) =>
              patchDraft({ priceSource: event.currentTarget.value as PriceSource })}
          >
            <option value="last">Last traded price</option>
            <option value="mark">Mark price</option>
            <option value="mid">Book mid price</option>
          </select>
          <small class="hint"
            >Display only. Execution always uses the last trade price, and limit orders never
            fill worse than their limit.</small
          >
        </label>
      </div>
      <button
        type="button"
        class="primary"
        data-testid="paper-account-settings"
        onclick={applySettings}
      >
        Apply settings
      </button>
      {#if settingsNote}<p class="note" role="status">{settingsNote}</p>{/if}
    {:else}
      <p class="empty-text">Select an account to edit its simulation settings.</p>
    {/if}
  </section>
</section>

<style>
  .manager {
    container-type: inline-size;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 8px;
    font-size: 12px;
  }
  .block {
    display: flex;
    flex-direction: column;
    gap: 6px;
    border: 1px solid var(--edge);
    border-radius: 5px;
    padding: 7px;
  }
  h3 {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 6px;
    font-size: 10px;
    font-weight: 600;
    color: var(--dim);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  h3 small {
    font-size: 10px;
    font-weight: 400;
    color: var(--muted);
    text-transform: none;
    letter-spacing: 0;
  }
  .account {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
    border: 1px solid var(--edge);
    border-radius: 5px;
    padding: 5px 6px;
  }
  .account.active {
    border-color: rgba(182, 167, 255, 0.55);
    background: rgba(41, 36, 55, 0.45);
  }
  .pick {
    flex: 1 1 160px;
    min-width: 0;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 2px 8px;
    text-align: left;
    padding: 2px 0;
  }
  .account-name {
    grid-column: 1;
    font-size: 12px;
    font-weight: 550;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .account-meta {
    grid-column: 1;
    color: var(--dim);
    font-size: 10px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .account-equity {
    grid-column: 2;
    grid-row: 1 / span 2;
    align-self: center;
    font-variant-numeric: tabular-nums;
    color: var(--muted);
    font-size: 11px;
  }
  .tag {
    font-style: normal;
    font-size: 9px;
    color: var(--purple);
    border: 1px solid rgba(182, 167, 255, 0.45);
    border-radius: 3px;
    padding: 0 3px;
    margin-inline-start: 4px;
  }
  .row-actions {
    display: inline-flex;
    gap: 3px;
  }
  .row-actions button {
    display: inline-flex;
    align-items: center;
    padding: 4px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    color: var(--muted);
  }
  .row-actions button:hover:not(:disabled) {
    border-color: var(--purple);
    color: var(--purple);
  }
  .row-actions button.danger:hover:not(:disabled) {
    border-color: var(--down);
    color: var(--down);
  }
  .inline-form {
    flex-basis: 100%;
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }
  .inline-form input {
    flex: 1 1 120px;
    min-width: 0;
  }
  .inline-form button {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    padding: 3px 7px;
    color: var(--muted);
    font-size: 11px;
  }
  .inline-form button:hover:not(:disabled) {
    border-color: var(--purple);
    color: var(--purple);
  }
  .confirm {
    flex-basis: 100%;
    display: flex;
    flex-direction: column;
    gap: 5px;
    border: 1px solid rgba(235, 132, 148, 0.5);
    border-radius: 4px;
    padding: 6px;
    background: rgba(235, 132, 148, 0.07);
  }
  .confirm p {
    margin: 0;
    font-size: 11px;
    line-height: 1.45;
    color: var(--muted);
  }
  .confirm-actions {
    display: flex;
    gap: 5px;
  }
  .confirm-actions button {
    min-height: 27px;
    padding: 3px 9px;
    border: 1px solid var(--edge);
    border-radius: 4px;
    font-size: 11px;
    color: var(--muted);
  }
  .confirm-actions button.danger-solid {
    border-color: var(--down);
    background: rgba(235, 132, 148, 0.18);
    color: var(--down);
  }
  .form-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px;
  }
  @container (max-width: 340px) {
    .form-grid {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  .field {
    display: grid;
    gap: 2px;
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
  .check {
    display: flex;
    align-items: center;
    gap: 5px;
    color: var(--muted);
    font-size: 11px;
  }
  .primary {
    align-self: flex-start;
    min-height: 29px;
    padding: 4px 12px;
    border: 1px solid rgba(182, 167, 255, 0.5);
    border-radius: 4px;
    background: var(--purple-bg);
    color: var(--purple);
    font-size: 12px;
    font-weight: 600;
  }
  .primary:hover:not(:disabled) {
    background: rgba(182, 167, 255, 0.2);
  }
  .hint {
    color: #918b9a;
    font-size: 10px;
    line-height: 1.4;
  }
  .note {
    color: var(--dim);
    font-size: 10px;
    line-height: 1.45;
  }
  .error {
    color: var(--down);
    font-size: 11px;
  }
  .empty-text {
    justify-content: flex-start;
    min-height: 0;
    padding: 4px 0;
  }
</style>
