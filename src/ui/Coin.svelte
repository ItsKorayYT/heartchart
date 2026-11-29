<script lang="ts">
  let { symbol, size = 26 }: { symbol: string; size?: number } = $props()
  const colors: Record<string, string> = {
    BTC: '#f39827',
    ETH: '#586caa',
    SOL: '#17141c',
    HYPE: '#8fe2d3',
    XRP: '#272a31',
    DOGE: '#b7a257',
    AVAX: '#df5154',
    LINK: '#305ce6',
    SUI: '#548dc0',
    BNB: '#d2a832',
    ADA: '#285ea6',
    LTC: '#62789b',
    DOT: '#be246c',
    USDC: '#2269ae',
    USDT: '#147c69',
  }
  const palette = ['#3e5779', '#705471', '#386960', '#755146', '#4d6083', '#695884']
  function fallbackColor(ticker: string) {
    let hash = 0
    for (const char of ticker) hash = (31 * hash + char.charCodeAt(0)) >>> 0
    return palette[hash % palette.length]
  }
</script>

<span
  class="coin"
  style:width={size + 'px'}
  style:height={size + 'px'}
  style:background={colors[symbol] ?? fallbackColor(symbol)}
  aria-hidden="true"
>
  {#if symbol === 'BTC'}
    <svg viewBox="0 0 32 32"
      ><g transform="rotate(12 16 16)" fill="white"
        ><path
          d="M10 8h7.1c4.1 0 6.4 1.5 6.4 4.4 0 1.7-.9 3.1-2.4 3.7 2.1.7 3 2 3 4 0 3.2-2.4 5-7.1 5H9.5l.5-2.8h2V10.7h-2zm5.3 2.8v4.1h2c2.1 0 3.1-.7 3.1-2.1 0-1.4-1-2-3-2zm0 6.8v4.6h2.5c2.4 0 3.5-.8 3.5-2.3 0-1.6-1.2-2.3-3.6-2.3z"
        /><path
          d="M14 5h1.8v4H14zm3.7 0h1.8v4h-1.8zM14 24h1.8v3.6H14zm3.7 0h1.8v3.6h-1.8z"
        /></g
      ></svg
    >
  {:else if symbol === 'ETH'}<svg viewBox="0 0 32 32"
      ><path fill="#f3f4fc" d="m16 3-8 13 8 4z" /><path
        fill="#b7c6ed"
        d="m16 3 8 13-8 4zM8 18l8 11v-7z"
      /><path fill="#e9eeff" d="m24 18-8 11v-7z" /></svg
    >
  {:else if symbol === 'SOL'}<svg viewBox="0 0 32 32"
      ><path fill="#80e9ce" d="m9 8 17 0-4 4H5z" /><path
        fill="#9cbbfa"
        d="M5 14h17l4 4H9z"
      /><path fill="#b59af9" d="M9 20h17l-4 4H5z" /></svg
    >
  {:else if symbol === 'HYPE'}<svg viewBox="0 0 32 32"
      ><path
        fill="#173b34"
        d="M3 19c3 0 2-9 6-9 4 0 3 10 7 10 4 0 3-12 8-12 5 0 6 11 2 14-4 3-7-4-11-2-4 3-5 5-8 4-2-1-3-3-4-5z"
      /></svg
    >
  {:else if symbol === 'XRP'}<svg viewBox="0 0 32 32"
      ><path
        fill="none"
        stroke="white"
        stroke-width="2.4"
        d="m6 8 6 6q4 4 8 0l6-6M6 24l6-6q4-4 8 0l6 6"
      /></svg
    >
  {:else if symbol === 'AVAX'}<svg viewBox="0 0 32 32"
      ><path fill="white" d="m16 5 3.5 6.5L12 25H4zm6 11 5 9H17z" /></svg
    >
  {:else if symbol === 'LINK'}<svg viewBox="0 0 32 32"
      ><path
        d="m16 5 9 5v12l-9 5-9-5V10z"
        fill="none"
        stroke="#fff"
        stroke-width="3.4"
      /></svg
    >
  {:else if symbol === 'SUI'}<svg viewBox="0 0 32 32"
      ><path
        d="M16 5c-2 5-8 10-8 15a8 8 0 0 0 16 0c0-5-6-10-8-15z"
        fill="none"
        stroke="white"
        stroke-width="2"
      /><path
        d="M12 17c5-2 9 5 9 6"
        fill="none"
        stroke="white"
        stroke-width="2"
      /></svg
    >
  {:else if symbol === 'BNB'}<svg viewBox="0 0 32 32" fill="white">
    <path d="m16 4 6 6-2.7 2.7-3.3-3.3-3.3 3.3L10 10z M4 16l3.2-3.2 3.2 3.2-3.2 3.2z M21.6 16l3.2-3.2L28 16l-3.2 3.2z M16 12.4l3.6 3.6-3.6 3.6-3.6-3.6z M10 22l2.7-2.7 3.3 3.3 3.3-3.3L22 22l-6 6z" />
  </svg>
  {:else if symbol === 'USDT'}<svg viewBox="0 0 32 32" fill="white">
    <path d="M7 7h18v4h-7v3h-4v-3H7z M14 17h4v8h-4z" />
    <ellipse cx="16" cy="15" rx="11" ry="2" fill="none" stroke="white" stroke-width="1.5" />
  </svg>
  {:else if symbol === 'USDC'}<svg viewBox="0 0 32 32" fill="none" stroke="white" stroke-width="2.2" stroke-linecap="round">
    <path d="M10 6a11.5 11.5 0 0 0 0 20 M22 6a11.5 11.5 0 0 1 0 20 M16 7v3m0 12v3 M20 12c-2-4-9-3-9 1 0 4 10 2 10 6 0 4-8 5-10 1" />
  </svg>
  {:else if symbol === 'DOT'}<svg viewBox="0 0 32 32" fill="white">
    {#each [0, 60, 120, 180, 240, 300] as angle}
      <ellipse cx="16" cy="6.5" rx="4" ry="2.5" transform={'rotate(' + angle + ' 16 16)'} />
    {/each}
  </svg>
  {:else}<b style:font-size={size * (['DOGE', 'LTC'].includes(symbol) ? 0.55 : 0.41) + 'px'}
      >{symbol === 'DOGE' ? 'Ð' : symbol === 'LTC' ? 'Ł' : symbol.slice(0, 2)}</b
    >{/if}
</span>

<style>
  .coin {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    border-radius: 50%;
    box-shadow: inset 0 0 0 1px #ffffff12;
    color: white;
  }
  .coin svg {
    width: 100%;
    height: 100%;
  }
</style>
