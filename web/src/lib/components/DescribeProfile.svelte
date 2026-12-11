<script lang="ts">
  import { ApiError, suggestProfile, type ProfileSuggestion } from '../api';
  import { t } from '../i18n';

  import { fmtEur } from '../format';
  // El texto es la descripcion del perfil: se guarda con el y lo lee la IA.
  let { text = $bindable(''), onapply }: { text?: string; onapply: (s: ProfileSuggestion) => void } = $props();
  let suggestion = $state<ProfileSuggestion | null>(null);
  let busy = $state(false);
  let error = $state('');
  let applied = $state(false);

  const lines = $derived.by(() => {
    const s = suggestion;
    if (!s) return [];
    const out: string[] = [];
    if (s.city) out.push(t('describe.city', { value: s.city }));
    if (s.budget_ideal !== null) out.push(t('describe.budgetIdeal', { value: fmtEur(s.budget_ideal) }));
    if (s.budget_max !== null) out.push(t('describe.budgetMax', { value: fmtEur(s.budget_max) }));
    if (s.household_gender) out.push(t('describe.household', { value: t(`gender.${s.household_gender}`) }));
    if (s.owner_must_not_live_in) out.push(t('describe.owner'));
    if (s.visits) out.push(t('describe.visits', { value: t(`visits.${s.visits}`) }));
    if (s.pets) out.push(t(`describe.pets.${s.pets}`));
    if (s.smokes === true) out.push(t('describe.smokes'));
    if (s.smokes === false) out.push(t('describe.noSmokers'));
    if (s.couple) out.push(t('describe.couple'));
    if (s.registration) out.push(t(`describe.registration.${s.registration}`));
    if (s.move_in) out.push(t('describe.moveIn', { value: s.move_in }));
    if (s.stay_months) out.push(t('describe.stay', { value: s.stay_months }));
    if (s.roommates_max != null) out.push(t('describe.roommatesMax', { value: s.roommates_max }));
    if (s.age_min != null || s.age_max != null) out.push(t('describe.ages', { min: s.age_min ?? '', max: s.age_max ?? '' }));
    if (s.roommates_occupation) out.push(t('describe.occupation', { value: t(`occupation.${s.roommates_occupation}`) }));
    if (s.private_bathroom) out.push(t('describe.privateBathroom'));
    for (const a of s.amenities_required ?? []) out.push(t('describe.amenityRequired', { value: t(`amenity.${a}`) }));
    for (const a of s.amenities_wanted ?? []) out.push(t('describe.amenityWanted', { value: t(`amenity.${a}`) }));
    // El modo se ve: "andando" cambia que sitios quedan cerca.
    for (const p of s.places) {
      const line = p.max_minutes !== null
        ? t('describe.placeLimit', { name: p.name, address: p.address, minutes: p.max_minutes })
        : t('describe.place', { name: p.name, address: p.address });
      out.push(p.mode === 'transit' ? line : `${line}, ${t(`describe.mode.${p.mode}`)}`);
    }
    return out;
  });

  async function suggest() {
    busy = true; error = ''; suggestion = null; applied = false;
    try { suggestion = await suggestProfile(text); } catch (e) {
      error = e instanceof ApiError ? String(e.detail) : String(e);
    } finally { busy = false; }
  }

  function apply() {
    if (suggestion) onapply(suggestion);
    suggestion = null;
    applied = true;
  }
</script>

<div class="describe">
  <label>{t('describe.label')}
    <textarea rows="4" maxlength="2000" bind:value={text} placeholder={t('describe.placeholder')}></textarea>
  </label>
  <p class="help">{t('describe.help')}</p>
  <button onclick={suggest} disabled={busy || !text.trim()}>{t('describe.suggest')}</button>
  {#if error}<p class="error" role="alert">{error}</p>{/if}
  {#if applied}<p class="help">{t('describe.review')}</p>{/if}
  {#if suggestion}
    {#if lines.length}
      <ul>{#each lines as l}<li>{l}</li>{/each}</ul>
      <button class="primary" onclick={apply}>{t('describe.apply')}</button>
    {:else}
      <p class="help">{t('describe.nothing')}</p>
    {/if}
  {/if}
</div>

<style>
  .describe { display: grid; gap: 8px; justify-items: start; margin-bottom: 16px; }
  label { display: grid; gap: 4px; width: 100%; font-size: 14px; }
  textarea { width: 100%; }
  ul { margin: 0; padding-left: 18px; }
  .help { color: var(--muted); font-size: 13px; margin: 0; }
  .error { color: var(--bad); margin: 0; font-size: 13px; }
</style>
