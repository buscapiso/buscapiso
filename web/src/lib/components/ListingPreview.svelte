<script lang="ts">
  import type { Listing } from '../api';
  import { href } from '../router.svelte';
  import { costLine, fmtEur } from '../format';
  import { t } from '../i18n';

  /** Vista previa de un anuncio junto a su tarjeta, sin salir de la lista.
   * `top` y `left`: donde va, en coordenadas de la ventana. */
  let { listing, top, left, onenter, onleave }: {
    listing: Listing; top: number; left: number;
    /** El puntero entra en la vista previa (para leerla o bajar) o sale de ella. */
    onenter?: () => void; onleave?: () => void;
  } = $props();
  const MAX_TEXT = 900;
  const text = $derived(listing.description.length > MAX_TEXT
    ? listing.description.slice(0, MAX_TEXT).replace(/\s+\S*$/, '') + '…' : listing.description);
  const flags = $derived([...(listing.scam_signals ?? []), ...listing.red_flags]);
  // A la altura de la tarjeta; si no cabe por abajo, sube lo justo.
  let box = $state<HTMLDivElement>();
  let height = $state(0);
  $effect(() => { listing; if (box) height = box.offsetHeight; });
  const y = $derived(Math.max(12, Math.min(top, innerHeight - height - 12)));
</script>

<div class="preview" bind:this={box} role="dialog" tabindex="-1" aria-label={t('preview.label', { title: listing.title || listing.neighbourhood })}
  style:top="{y}px" style:left="{left}px" onmouseenter={onenter} onmouseleave={onleave}>
  {#if listing.photo}<img src={listing.photo} alt="" />{/if}
  <p class="cost"><strong>{fmtEur(listing.total_cost)}</strong> {t('listing.perMonth')} <small>{costLine(listing)}</small></p>
  <h3>{listing.title || listing.neighbourhood}</h3>
  {#if listing.summary}<p class="summary">{listing.summary}</p>{/if}
  {#if flags.length}
    <div class="flags"><strong>{t('listing.redFlags')}</strong><ul>{#each flags as x}<li>{x}</li>{/each}</ul></div>
  {/if}
  {#if listing.pros.length || listing.cons.length}
    <div class="proscons">
      {#if listing.pros.length}<div><strong>{t('listing.pros')}</strong><ul>{#each listing.pros as x}<li>{x}</li>{/each}</ul></div>{/if}
      {#if listing.cons.length}<div><strong>{t('listing.cons')}</strong><ul>{#each listing.cons as x}<li>{x}</li>{/each}</ul></div>{/if}
    </div>
  {/if}
  {#if listing.ai_facts?.length}
    <ul class="facts" aria-label={t('listing.aiRead')}>
      {#each listing.ai_facts as f}<li><span>{f.label}</span> {f.value}</li>{/each}
    </ul>
  {/if}
  {#if text}<div class="text"><strong>{t('listing.description')}</strong><p>{text}</p></div>{/if}
  {#if listing.reasons.length}
    <div class="why"><strong>{t('listing.why')}</strong><ul>{#each listing.reasons as r}<li>{r}</li>{/each}</ul></div>
  {/if}
  <p class="links"><a href={href({ name: 'listing', id: listing.id })}>{t('preview.open')}</a>
    <a href={listing.url} target="_blank" rel="noopener noreferrer">{t('listing.open', { portal: listing.portal })}</a></p>
</div>

<style>
  .preview {
    position: fixed; z-index: 50; width: min(440px, calc(100vw - 24px)); max-height: calc(100vh - 24px); overflow: auto;
    background: var(--surface); border: 1px solid var(--ink); box-shadow: 0 10px 30px rgb(0 0 0 / 0.18);
    padding: 14px 16px; font-size: 14px;
  }
  img { width: 100%; max-height: 240px; object-fit: cover; display: block; margin-bottom: 10px; }
  .cost { margin: 0; }
  .cost strong { font-size: 22px; }
  h3 { margin: 2px 0 6px; font-size: 18px; font-family: var(--serif); }
  .summary { margin: 0 0 8px; font-style: italic; }
  ul { margin: 2px 0 8px; padding-left: 18px; }
  .flags { color: var(--bad); }
  .proscons { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  .facts { list-style: none; padding: 0; display: flex; flex-wrap: wrap; gap: 4px 12px; font-size: 13px; }
  .facts span { color: var(--muted); }
  .text p { margin: 2px 0 8px; white-space: pre-line; }
  .why { font-size: 13px; color: var(--muted); }
  .links { display: flex; gap: 16px; margin: 6px 0 0; }
</style>
