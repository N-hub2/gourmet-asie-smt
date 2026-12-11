<script setup lang="ts">
import { orderRecap, type ChildDrink, type RecapRow } from '../lib/order-recap'
import { euro, type CartLine, type Drink } from '../lib/waiter-orders'
import { noteLabel, type DrinkNote } from '../lib/order-notes'
// The order as it is read back to the customers: menus, each child's drink, then drinks.
const props = defineProps<{ cart: CartLine[]; catalog: Drink[]; links: ChildDrink[]; notes: DrinkNote[]; locked: boolean; unavailable: string[]; readonly?: boolean; changes?: Record<string, number> }>()
const emit = defineEmits<{ quantity: [drink: Drink, quantity: number]; remove: [id: string]; addMenu: [drink: Drink]; removeMenu: [drink: Drink]; askDrink: [formula: Drink]; clearDrink: [link: ChildDrink]; note: [next: DrinkNote, old?: DrinkNote]; childNote: [link: ChildDrink, text: string] }>()
const list = ref<HTMLElement | null>(null)
const recap = computed(() => orderRecap(props.cart, props.catalog, props.links))
const listed = computed(() => recap.value.drinks.reduce((n, row) => n + row.quantity, 0))
const forChildren = computed(() => recap.value.drinkCount - listed.value)
const sections = computed(() => [
  { key: 'menus', title: recap.value.menuCount > 1 ? 'Menus' : 'Menu', note: forChildren.value ? `${forChildren.value} boisson${forChildren.value > 1 ? 's' : ''} enfant` : '', count: recap.value.menuCount, rows: recap.value.menus },
  { key: 'boissons', title: listed.value > 1 ? 'Boissons' : 'Boisson', note: '', count: listed.value, rows: recap.value.drinks },
].filter(section => section.count))
const name = (row: RecapRow) => row.drink?.productName ?? 'Boisson à vérifier'
const title = (row: RecapRow) => row.drink ? `${row.drink.productName}, ${row.drink.variantName}` : name(row)
function less(row: RecapRow) {
  if (!row.drink) emit('remove', row.line.variantId)
  else if (row.children.length) emit('removeMenu', row.drink)
  else emit('quantity', row.drink, row.line.quantity - 1)
}
function more(row: RecapRow) {
  if (!row.drink) return
  if (row.children.length) emit('addMenu', row.drink)
  else emit('quantity', row.drink, row.line.quantity + 1)
}
const notesOf = (row: RecapRow) => props.notes.filter(note => note.variantId === row.line.variantId)
const noted = (row: RecapRow) => notesOf(row).reduce((n, note) => n + note.quantity, 0)
interface Editing { name: string; categoryName: string; text: string; quantity: number; max: number; existing: boolean; save: (text: string, quantity: number) => void }
const editing = shallowRef<Editing | null>(null)
function editNote(row: RecapRow, chosen?: DrinkNote) {
  const left = row.quantity - noted(row)
  // Every unit already has its note: the button opens the first one.
  const old = chosen ?? (left < 1 ? notesOf(row)[0] : undefined)
  const max = left + (old?.quantity ?? 0)
  editing.value = { name: name(row), categoryName: row.drink?.categoryName ?? '', text: old?.text ?? '', quantity: old?.quantity ?? max, max, existing: !!old, save: (text, quantity) => emit('note', { variantId: row.line.variantId, text, quantity }, old) }
}
function editChildNote(child: { link: ChildDrink; name: string }) {
  const categoryName = props.catalog.find(drink => drink.variantId === child.link.drink)?.categoryName ?? ''
  editing.value = { name: child.name, categoryName, text: child.link.note ?? '', quantity: 1, max: 1, existing: !!child.link.note, save: text => emit('childNote', child.link, text) }
}
function saveNote(text: string, quantity: number) { editing.value?.save(text, quantity); editing.value = null }
// The article just added is always visible.
watch(() => props.cart.length, async (now, before) => {
  if (props.readonly || now <= before) return
  const added = props.cart[now - 1]?.variantId
  await nextTick(); list.value?.querySelector(`[data-line="${added}"]`)?.scrollIntoView({ block: 'nearest' })
})
</script>
<template>
  <section ref="list" class="order-lines" :class="{ 'order-recap': readonly }" aria-label="Votre commande">
    <p v-if="!cart.length" class="order-empty">{{ readonly ? 'Aucun article à afficher.' : 'Touchez un article pour l’ajouter.' }}</p>
    <template v-for="section in sections" :key="section.key">
      <h3 class="lines-title" :class="`title-${section.key}`"><span>{{ section.title }} <small>{{ section.note }}</small></span><strong>{{ section.count }}</strong></h3>
      <ol :class="`rows-${section.key}`">
        <li v-for="(row, index) in section.rows" :key="row.line.variantId" :data-line="row.line.variantId">
          <div class="line-row">
            <span class="line-number" aria-hidden="true">{{ index + 1 }}</span>
            <div class="line-name">
              <strong>{{ name(row) }}</strong>
              <div class="line-detail"><small v-if="row.line.expectedPriceCents">{{ row.drink?.variantName }}</small><span class="line-price" :class="{ 'line-free': !row.line.expectedPriceCents }">{{ row.line.expectedPriceCents ? euro(row.quantity * row.line.expectedPriceCents) : 'Gratuit' }}</span></div>
              <p v-if="changes?.[row.line.variantId] !== undefined" class="price-change">Ancien prix : {{ euro(changes[row.line.variantId]!) }} · Nouveau prix : {{ euro(row.line.expectedPriceCents) }}</p>
              <p v-if="unavailable.includes(row.line.variantId)" role="alert">Boisson indisponible</p>
            </div>
            <strong v-if="readonly" class="line-times">× {{ row.quantity }}</strong>
            <template v-else>
              <button v-if="section.key === 'boissons' && row.drink" type="button" class="line-note-button" :class="{ noted: noted(row) }" :disabled="locked" aria-haspopup="dialog" :aria-label="`Note : ${title(row)}`" @click="editNote(row)">Note</button>
              <button type="button" class="line-button" :class="{ 'line-remove': row.quantity === 1 }" :disabled="locked" :aria-label="row.quantity === 1 ? `Retirer ${name(row)}` : `Retirer une unité : ${title(row)}`" @click="less(row)">{{ row.quantity === 1 ? '✕' : '−' }}</button>
              <output :aria-label="`Quantité : ${title(row)}`">{{ row.quantity }}</output>
              <button type="button" class="line-button" :disabled="locked || !row.drink || row.line.quantity >= 30" :aria-label="`Augmenter : ${title(row)}`" @click="more(row)">+</button>
            </template>
          </div>
          <ul v-if="notesOf(row).length" class="line-notes" :aria-label="`Notes : ${title(row)}`">
            <li v-for="note in notesOf(row)" :key="note.text">
              <span v-if="readonly">{{ noteLabel(note, row.quantity) }}</span>
              <template v-else><button type="button" class="line-note" :disabled="locked" :aria-label="`Modifier la note : ${title(row)}, ${noteLabel(note, row.quantity)}`" @click="editNote(row, note)">{{ noteLabel(note, row.quantity) }}</button><button type="button" class="line-button line-remove" :disabled="locked" :aria-label="`Supprimer la note : ${title(row)}, ${noteLabel(note, row.quantity)}`" @click="emit('note', { ...note, text: '' }, note)">✕</button></template>
            </li>
          </ul>
          <ol v-if="row.children.length" class="line-children" :aria-label="`Boissons : ${name(row)}`">
            <li v-for="(child, n) in row.children" :key="n" class="line-child">
              <span>Enfant {{ n + 1 }} :</span>
              <template v-if="child"><div class="line-child-name"><strong>{{ child.name }}</strong> <span class="line-free">Gratuit</span><small v-if="child.link.note" class="item-note">{{ child.link.note }}</small></div><button v-if="!readonly" type="button" class="line-note-button" :class="{ noted: child.link.note }" :disabled="locked" aria-haspopup="dialog" :aria-label="`Note : ${child.name}, ${name(row)}, enfant ${n + 1}`" @click="editChildNote(child)">Note</button><button v-if="!readonly" type="button" class="line-button line-remove" :disabled="locked" :aria-label="`Retirer la boisson : ${name(row)}, enfant ${n + 1}`" @click="emit('clearDrink', child.link)">✕</button></template>
              <strong v-else-if="readonly">sans boisson</strong>
              <button v-else type="button" class="line-choose" :disabled="locked" :aria-label="`Choisir la boisson : ${name(row)}, enfant ${n + 1}`" @click="row.drink && emit('askDrink', row.drink)">Choisir la boisson</button>
            </li>
          </ol>
        </li>
      </ol>
    </template>
    <NoteDialog v-if="editing" v-bind="{ name: editing.name, categoryName: editing.categoryName, text: editing.text, quantity: editing.quantity, max: editing.max, existing: editing.existing }" @save="saveNote" @remove="saveNote('', 0)" @close="editing = null" />
  </section>
</template>
