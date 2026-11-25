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
  }
</script>

<span
  class="coin"
  style:width={size + 'px'}
  style:height={size + 'px'}
  style:background={colors[symbol] ?? '#474154'}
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
  {:else}<b style:font-size={size * 0.55 + 'px'}
      >{symbol === 'DOGE' ? 'Ð' : symbol.slice(0, 1)}</b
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
