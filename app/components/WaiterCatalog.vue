<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { includedDrinks, registerTabs } from '#shared/restaurant/register-layout'
import { euro, type CartLine, type Drink } from '../lib/waiter-orders'
const props = defineProps<{ catalog: Drink[]; cart: CartLine[]; disabled: boolean }>()
const emit = defineEmits<{ quantity: [drink: Drink, quantity: number]; childDrink: [formula: Drink, drink: Drink] }>()
const selected = ref(''), searching = ref(false), search = ref(''), opened = ref('')
const childDrinks = ref<Drink[]>([]), childFormula = ref<Drink | null>(null)
const input = ref<HTMLInputElement | null>(null), dialog = ref<HTMLDialogElement | null>(null)
const tabs = computed(() => registerTabs(props.catalog))
const tab = computed(() => tabs.value.find(t => t.id === selected.value) ?? tabs.value[0])
const query = computed(() => search.value.trim().toLocaleLowerCase('fr-FR'))
interface Tile { id: string; label: string; detail: string; code: string; drinks: Drink[] }
const tiles = computed<Tile[]>(() => searching.value
  ? query.value ? props.catalog.filter(d => `${d.productName} ${d.variantName}`.toLocaleLowerCase('fr-FR').includes(query.value)).map(d => ({ id: d.variantId, label: d.productName, detail: d.variantName, code: '', drinks: [d] })) : []
  : (tab.value?.tiles ?? []).map(tile => ({ ...tile, detail: tab.value?.label === 'Menu' ? tile.drinks[0]!.variantName : '' })))
const choice = computed(() => childDrinks.value.length ? { label: `Boisson de l’enfant — ${childFormula.value?.productName}`, drinks: childDrinks.value } : tiles.value.find(tile => tile.id === opened.value))
const amount = (id: string) => props.cart.find(l => l.variantId === id)?.quantity ?? 0
const total = (drinks: Drink[]) => drinks.reduce((n, d) => n + amount(d.variantId), 0)
const full = (drink: Drink) => props.disabled || amount(drink.variantId) >= 30 || (!amount(drink.variantId) && props.cart.length >= 30)
const addLabel = (drink: Drink) => `Ajouter une unité : ${drink.productName}, ${drink.variantName}`
function price(drinks: Drink[]) {
  const lowest = Math.min(...drinks.map(d => d.priceCents))
  if (drinks.some(d => d.priceCents !== lowest)) return `dès ${euro(lowest)}`
  return lowest ? euro(lowest) : 'Inclus'
}
const isMenu = computed(() => !searching.value && tab.value?.label === 'Menu')
const period = (tile: Tile) => isMenu.value ? tile.drinks[0]!.variantName.startsWith('Midi') ? 'key-midi' : 'key-soir' : ''
function add(drink: Drink) {
  emit('quantity', drink, amount(drink.variantId) + 1)
  // A child's formula includes a drink: ask for it right away, so it is not forgotten.
  ask(drink)
}
function ask(formula: Drink) {
  const drinks = includedDrinks(props.catalog, formula)
  if (!drinks.length) return
  childFormula.value = formula; childDrinks.value = drinks
  void nextTick(() => { if (!dialog.value?.open) dialog.value?.showModal() })
}
defineExpose({ add, ask })
function choose(id: string) { selected.value = id; searching.value = false; search.value = '' }
async function toggleSearch() {
  searching.value = !searching.value; search.value = ''
  if (searching.value) { await nextTick(); input.value?.focus() }
}
async function open(id: string) { opened.value = id; await nextTick(); dialog.value?.showModal() }
function pick(drink: Drink) {
  const formula = childFormula.value
  dialog.value?.close()
  if (formula) emit('childDrink', formula, drink)
  else add(drink)
}
function closed() { opened.value = ''; childDrinks.value = []; childFormula.value = null }
</script>
<template>
  <section class="order-catalog" aria-labelledby="catalogue-title">
    <h2 id="catalogue-title" class="sr-only">Choisir les boissons</h2>
    <p v-if="!catalog.length" class="empty-state">Aucune boisson disponible. Contactez le responsable.</p>
    <template v-else>
      <div class="order-tabs" role="group" aria-label="Catégories">
        <button v-for="item in tabs" :key="item.id" type="button" :aria-pressed="!searching && item.id === tab?.id" @click="choose(item.id)">{{ item.label }}</button>
        <button type="button" :aria-pressed="searching" aria-label="Rechercher" @click="toggleSearch"><span aria-hidden="true">🔍</span></button>
      </div>
      <input v-if="searching" ref="input" v-model="search" class="order-search" type="search" autocomplete="off" aria-label="Rechercher une boisson" placeholder="Nom de la boisson">
      <p v-if="query && !tiles.length" class="empty-state">Rien ne correspond à votre recherche.</p>
      <ul v-else class="order-keys" :class="{ 'keys-menu': isMenu }" :aria-label="searching ? 'Résultats' : tab?.label">
        <li v-for="tile in tiles" :key="tile.id">
          <button v-if="tile.drinks.length === 1" type="button" class="order-key" :class="[period(tile), { 'key-chosen': total(tile.drinks) }]" :disabled="full(tile.drinks[0]!)" :aria-label="addLabel(tile.drinks[0]!)" @click="add(tile.drinks[0]!)">
            <span class="key-name">{{ tile.label }}<small v-if="tile.detail">{{ tile.detail }}</small></span><span class="key-foot"><span>{{ tile.code }}</span><span>{{ price(tile.drinks) }}</span></span>
            <span v-if="total(tile.drinks)" class="key-count" aria-hidden="true">{{ total(tile.drinks) }}</span>
          </button>
          <button v-else type="button" class="order-key" :class="[period(tile), { 'key-chosen': total(tile.drinks) }]" aria-haspopup="dialog" @click="open(tile.id)">
            <span class="key-name">{{ tile.label }}&nbsp;…</span><span class="key-foot"><span>{{ tile.code }}</span><span>{{ price(tile.drinks) }}</span></span>
            <span v-if="total(tile.drinks)" class="key-count"><span class="sr-only">Quantité : </span>{{ total(tile.drinks) }}</span>
          </button>
        </li>
      </ul>
    </template>
    <dialog ref="dialog" class="choice-dialog" aria-labelledby="choice-title" @click.self="dialog?.close()" @close="closed">
      <template v-if="choice">
        <div class="choice-head"><h3 id="choice-title">{{ choice.label }}</h3><button type="button" class="secondary-button" @click="dialog?.close()">{{ childDrinks.length ? 'Sans boisson' : 'Fermer' }}</button></div>
        <ul class="choice-list">
          <li v-for="drink in choice.drinks" :key="drink.variantId">
            <button type="button" class="order-key" :class="{ 'key-chosen': amount(drink.variantId) }" :disabled="full(drink)" :aria-label="addLabel(drink)" @click="pick(drink)">
              <span class="key-name">{{ childFormula ? drink.productName.replace(' (menu enfant)', '') : drink.productName }}</span><span class="key-foot"><span>{{ childFormula ? '' : drink.variantName }}</span><span>{{ price([drink]) }}</span></span>
              <span v-if="amount(drink.variantId)" class="key-count" aria-hidden="true">{{ amount(drink.variantId) }}</span>
            </button>
          </li>
        </ul>
      </template>
    </dialog>
  </section>
</template>
