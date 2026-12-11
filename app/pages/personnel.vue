<script setup lang="ts">
import type { StaffSession } from '../../shared/types/auth'
import { euro, type Drink } from '../lib/waiter-orders'
import { orderRecap, waitingFormula, type ChildDrink } from '../lib/order-recap'
definePageMeta({ middleware: 'staff' })
const { data: staff } = await useFetch<StaffSession>('/api/auth/me')
if (!staff.value) throw createError({ statusCode: 401, message: 'Connexion requise' })
const w = useWaiterOrders(staff.value)
const { tables, catalog, cart, step, table, attempt, online, stale, loadingTables, loadingCatalog, busy, sending, error, notice, lastValidAt, priceChanges, unavailable, sessionExpired, canAct, locked, reviewValid, totalCents } = w
const { links, notes, receipt, loggingOut, authIssue, priceAcknowledged, reviewRevision } = w
const catalogView = useTemplateRef<{ add: (drink: Drink) => void; ask: (formula: Drink) => void }>('catalogView')
const amount = (id: string) => cart.value.find(line => line.variantId === id)?.quantity ?? 0
const recap = computed(() => orderRecap(cart.value, catalog.value, links.value))
function link(formula: string, drink: Drink, quantity: number) {
  w.quantity(drink, quantity)
  if (amount(drink.variantId) === quantity) links.value = [...links.value, { formula, drink: drink.variantId }]
}
function setQuantity(drink: Drink, quantity: number) {
  // A child's drink taken from its own tab goes to a child still waiting for one.
  const formula = quantity > amount(drink.variantId) ? waitingFormula(cart.value, catalog.value, links.value, drink) : undefined
  if (formula) link(formula, drink, quantity)
  else w.quantity(drink, quantity)
}
function clearDrink(gone: ChildDrink) {
  links.value = links.value.filter(item => item !== gone)
  const drink = catalog.value.find(item => item.variantId === gone.drink)
  if (drink) w.quantity(drink, amount(gone.drink) - 1)
  else w.remove(gone.drink)
}
function removeMenu(formula: Drink) {
  const given = links.value.filter(item => item.formula === formula.variantId)
  // The last child leaves with its drink, unless one child has none.
  if (given.length >= amount(formula.variantId)) clearDrink(given.at(-1)!)
  w.quantity(formula, amount(formula.variantId) - 1)
}
// Full-screen order taking: nothing but the order, the categories and the drink keys.
const orderMode = computed(() => step.value === 'catalog' && !receipt.value && !attempt.pending && !attempt.blocked)
const reviewHeading = ref<HTMLElement | null>(null), priceSummary = ref<HTMLElement | null>(null)
watch([step, reviewRevision], async () => {
  if (step.value !== 'review') return
  await nextTick()
  const target = Object.keys(priceChanges.value).length ? priceSummary.value : reviewHeading.value
  target?.focus(); target?.scrollIntoView({ block: 'start' })
})
</script>
<template>
  <main class="waiter-shell waiter-app" :class="{ 'order-mode': orderMode }">
    <header v-if="!orderMode" class="waiter-header">
      <div><p class="eyebrow">Gourmet d’Asie</p><PageTitle>Espace du personnel</PageTitle></div>
      <nav aria-label="Compte"><NuxtLink v-if="staff?.role === 'ADMIN'" to="/admin">Administration</NuxtLink><button class="secondary-button" :disabled="loggingOut || sessionExpired" @click="w.logout">Se déconnecter</button></nav>
    </header>
    <p class="validation-note">Catalogue non validé : ne pas utiliser pour un service réel avant confirmation du responsable.</p>
    <WaiterConnection v-if="!orderMode || stale || !online" :online="online" :stale="stale" :last-valid-at="lastValidAt" @refresh="w.refresh" />
    <p v-if="error" class="alert-box" role="alert">{{ error }}</p>
    <p v-if="notice" class="notice-box" role="status">{{ notice }}</p>
    <NuxtLink v-if="sessionExpired" class="reconnect-link" to="/connexion">Se reconnecter avec le même compte</NuxtLink>
    <button v-if="authIssue === 'forbidden'" :disabled="busy || !online || loggingOut" @click="w.recheckAuthorization">Vérifier mes droits</button>
    <section v-if="attempt.pending || attempt.blocked" class="pending-panel" aria-labelledby="pending-title">
      <h2 id="pending-title">{{ sending ? 'Envoi en cours…' : '⚠ Envoi à vérifier' }}</h2><p>{{ sending ? 'Attendez la confirmation du serveur.' : attempt.message }}</p>
      <p>Ne créez pas une autre commande pour remplacer cet envoi. Le suivi de cet onglet peut être perdu si vous fermez le navigateur.</p>
      <button v-if="attempt.pending && !attempt.blocked" :disabled="!online || sending || busy || loggingOut || authIssue !== 'none'" @click="w.send">{{ sending ? 'Vérification en cours…' : 'Vérifier l’envoi' }}</button>
    </section>
    <template v-if="receipt">
      <WaiterReceipt :receipt="receipt" @displayed="w.receiptDisplayed" />
      <button :disabled="locked" @click="w.backToTables">Retour aux tables</button>
    </template>
    <section v-else-if="step === 'tables'" class="waiter-tables" aria-labelledby="tables-title">
      <div class="section-heading"><h2 id="tables-title">Choisir une table</h2></div>
      <p v-if="loadingTables" class="empty-state" role="status">Chargement des tables…</p>
      <p v-else-if="!tables.length" class="empty-state">{{ stale ? 'Les tables ne peuvent pas être chargées.' : 'Aucune table configurée. Contactez le responsable.' }}</p>
      <TableZones v-slot="{ table: item }" :tables="tables"><WaiterTableCard :table="item" :disabled="!canAct" @select="w.selectTable(item.tableId)" /></TableZones>
      <p v-if="busy" role="status">Ouverture de la visite et chargement du catalogue…</p>
    </section>
    <section v-else-if="orderMode" class="order-screen">
      <header class="order-top"><button type="button" aria-label="Retour aux tables" :disabled="locked" @click="w.backToTables"><span aria-hidden="true">←</span></button><h1>Table {{ table?.tableName }}</h1><span v-if="loadingCatalog" role="status">Vérification…</span></header>
      <OrderLines :cart="cart" :catalog="catalog" :links="links" :notes="notes" :locked="locked" :unavailable="unavailable" @quantity="setQuantity" @remove="w.remove" @add-menu="drink => catalogView?.add(drink)" @remove-menu="removeMenu" @ask-drink="drink => catalogView?.ask(drink)" @clear-drink="clearDrink" @note="w.setNote" @child-note="w.setChildNote" />
      <WaiterCatalog ref="catalogView" :catalog="catalog" :cart="cart" :disabled="locked" @quantity="setQuantity" @child-drink="(formula, drink) => link(formula.variantId, drink, amount(drink.variantId) + 1)" />
      <footer class="order-total">
        <div><small>{{ recap.menuCount }} menu{{ recap.menuCount > 1 ? 's' : '' }} · {{ recap.drinkCount }} boisson{{ recap.drinkCount > 1 ? 's' : '' }}</small><strong>{{ euro(totalCents) }}</strong></div>
        <button :disabled="!canAct || !cart.length || loadingCatalog" @click="w.review">Vérifier la commande</button>
      </footer>
    </section>
    <section v-else class="ordering-section">
      <div class="section-heading"><div><p class="eyebrow">{{ table ? `Table ${table.tableName}` : 'Visite à vérifier' }}</p><h2 ref="reviewHeading" tabindex="-1">{{ step === 'review' ? 'Vérifier avant l’envoi' : 'Prendre une commande' }}</h2></div><button class="secondary-button" :disabled="locked" @click="w.backToTables">Retour aux tables</button></div>
      <section v-if="step === 'review' && Object.keys(priceChanges).length" ref="priceSummary" class="price-summary notice-box" tabindex="-1" aria-labelledby="price-summary-title">
        <h3 id="price-summary-title">Nouveaux prix à vérifier</h3>
        <p v-for="line in cart.filter(line => priceChanges[line.variantId] !== undefined)" :key="line.variantId">{{ catalog.find(d => d.variantId === line.variantId)?.productName }} · {{ catalog.find(d => d.variantId === line.variantId)?.variantName }} · {{ line.quantity }} unité(s) : {{ euro(priceChanges[line.variantId]!) }} → {{ euro(line.expectedPriceCents) }} par unité</p>
        <label><input v-model="priceAcknowledged" type="checkbox" :disabled="locked"> J’ai vérifié les nouveaux prix.</label>
      </section>
      <p v-if="loadingCatalog" role="status">Vérification du catalogue…</p>
      <div class="order-layout">
        <div v-if="step === 'review'" class="review-explanation"><p>Une commande envoyée ne peut plus être modifiée ici.</p><p v-if="Object.keys(priceChanges).length" class="price-change">Les prix ont changé. Votre confirmation porte sur les nouveaux prix affichés.</p><button class="secondary-button" :disabled="locked" @click="w.edit">Modifier le panier</button></div>
        <section class="cart-panel" aria-labelledby="recap-title">
          <h2 id="recap-title">À confirmer avec le client</h2>
          <OrderLines readonly :cart="cart" :catalog="catalog" :links="links" :notes="notes" :locked="true" :changes="priceChanges" :unavailable="unavailable" />
          <div class="cart-total"><span>Total</span><strong>{{ euro(totalCents) }}</strong></div>
        </section>
      </div>
      <footer v-if="!attempt.pending && !attempt.blocked" class="order-action-bar">
        <div><small>{{ recap.menuCount }} menu{{ recap.menuCount > 1 ? 's' : '' }} · {{ recap.drinkCount }} boisson{{ recap.drinkCount > 1 ? 's' : '' }}</small><strong>{{ euro(totalCents) }}</strong></div>
        <button :disabled="!canAct || !reviewValid || !cart.length || loadingCatalog || unavailable.length > 0 || (!!Object.keys(priceChanges).length && !priceAcknowledged)" @click="w.send">{{ sending ? 'Envoi en cours…' : Object.keys(priceChanges).length ? 'Confirmer les nouveaux prix' : 'Envoyer la commande' }}</button>
      </footer>
    </section>
  </main>
</template>
