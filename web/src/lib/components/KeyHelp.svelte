<script lang="ts">
  import { t } from '../i18n';
  import { TRIAGE_KEYS } from '../keyboard';

  let { open = $bindable(false) }: { open?: boolean } = $props();
</script>

<svelte:window onkeydown={(e) => { if (open && e.key === 'Escape') open = false; }} />

<button class="hint" aria-expanded={open} aria-controls="key-help" title={t('keys.title')} onclick={() => (open = !open)}>
  <kbd>?</kbd> <span>{t('keys.hint')}</span></button>
{#if open}
  <div id="key-help" class="help" role="region" aria-label={t('keys.title')}>
    <h3>{t('keys.title')}</h3>
    <dl>
      {#each TRIAGE_KEYS as [key, action]}
        <dt><kbd>{key}</kbd></dt><dd>{t(`keys.${action}`)}</dd>
      {/each}
    </dl>
    <button onclick={() => (open = false)}>{t('keys.close')}</button>
  </div>
{/if}

<style>
  .hint { border-color: transparent; background: none; color: var(--muted); font-size: 13px; padding: 2px 6px; }
  kbd { font-family: var(--mono, monospace); border: 1px solid var(--line-strong); padding: 0 5px; border-radius: 3px; background: var(--box); }
  .help { border: 1.5px solid var(--ink); background: var(--box); padding: 8px 14px 12px; margin: 6px 0 10px; max-width: 360px; }
  h3 { margin: 0 0 6px; font-size: 16px; }
  dl { display: grid; grid-template-columns: auto 1fr; gap: 3px 12px; margin: 0 0 8px; font-size: 14px; }
  dt, dd { margin: 0; }
</style>
