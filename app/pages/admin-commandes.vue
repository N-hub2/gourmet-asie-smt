<script setup lang="ts">
import type { StaffSession } from '../../shared/types/auth'
import { euro } from '../lib/waiter-orders'
import { orderStatuses, orderTime, statusIcons, statusLabels, type OrderStatus } from '../lib/admin-orders'
definePageMeta({ middleware: 'staff', path: '/admin/commandes' })
const { data: staff } = await useFetch<StaffSession>('/api/auth/me')
if (!staff.value) throw createError({ statusCode: 401, message: 'Connexion requise' })
if (staff.value.role !== 'ADMIN') await navigateTo('/personnel')
const d = useAdminOrders(staff.value)
const { tables, visibleOrders, orders, statusFilter, tableFilter, canLoadMore, loadingMore, selectedId, detail, loadingDetail, detailError, online, stale, loading, working, loggingOut, error, notice, lastValidAt, authIssue, canAct, nextStep, cancellable, reviewCount, cancelOpen, cancelReason, cancelError, closeTarget } = d
const icon = { Libre: '✓', Occupée: '●', 'À vérifier': '⚠' }
const filteredTable = computed(() => tables.value.find(table => table.tableId === tableFilter.value))
const detailTable = computed(() => orders.value.find(row => row.id === selectedId.value)?.tableName ?? 'Commande')
const closePanel = ref<HTMLElement | null>(null)
watch(closeTarget, async target => { if (target) { await nextTick(); closePanel.value?.focus(); closePanel.value?.scrollIntoView({ block: 'center' }) } })
// The order list sits below 47 tables: bring it into view instead of leaving staff to scroll.
const ordersHeading = ref<HTMLElement | null>(null)
async function showOrders() { await nextTick(); ordersHeading.value?.focus(); ordersHeading.value?.scrollIntoView({ block: 'start' }) }
function onTable(id: string) { d.setTableFilter(id); if (tableFilter.value) void showOrders() }
function onStatus(event: Event) { d.setStatusFilter((event.target as HTMLSelectElement).value as OrderStatus | '') }
</script>
<template>
  <main class="waiter-shell admin-orders">
    <header class="waiter-header">
      <div><p class="eyebrow">Gourmet d’Asie</p><PageTitle>Tableau des commandes</PageTitle><p class="muted">Suivi central des tables et des boissons</p></div>
      <nav aria-label="Compte"><NuxtLink to="/admin">Gestion du catalogue</NuxtLink><NuxtLink to="/personnel">Espace du personnel</NuxtLink><button class="secondary-button" :disabled="loggingOut || working || authIssue === 'unauthorized'" @click="d.logout">Se déconnecter</button></nav>
    </header>
    <p class="validation-note">Catalogue non validé : ne pas utiliser pour un service réel avant confirmation du responsable.</p>
    <WaiterConnection :online="online" :stale="stale" :last-valid-at="lastValidAt" @refresh="d.refresh" />
    <p v-if="error" class="alert-box" role="alert">{{ error }}</p>
    <p v-if="notice" class="notice-box" role="status">{{ notice }}</p>
    <NuxtLink v-if="authIssue === 'unauthorized'" class="reconnect-link" to="/connexion">Se reconnecter</NuxtLink>

    <section aria-labelledby="admin-tables-title">
      <div class="section-heading"><div><p class="eyebrow">Salle du restaurant</p><h2 id="admin-tables-title">Tables</h2></div><button class="secondary-button" @click="showOrders">Aller aux commandes ↓</button><span v-if="reviewCount" class="review-badge">⚠ {{ reviewCount }} table(s) à vérifier</span></div>
      <p v-if="loading" class="empty-state" role="status">Chargement du tableau…</p>
      <p v-else-if="!tables.length" class="empty-state">{{ stale ? 'Les tables ne peuvent pas être chargées.' : 'Aucune table configurée.' }}</p>
      <TableZones v-slot="{ table }" :tables="tables">
        <div class="table-card admin-table" :class="{ 'table-inactive': !table.active, 'table-free': table.active && table.displayStatus === 'Libre', 'table-occupied': table.active && table.displayStatus === 'Occupée', 'table-review': table.active && table.needsReview, 'table-selected': tableFilter === table.tableId }">
          <span class="table-card-top"><strong>{{ table.tableName }}</strong><span aria-hidden="true">{{ table.active ? icon[table.displayStatus] : '⊘' }}</span></span>
          <span class="status-label">{{ table.active ? table.displayStatus : 'Indisponible' }}</span>
          <TableSeats :name="table.tableName" />
          <span v-if="table.needsReview" class="table-note">Aucune commande effective depuis 2 min ou plus</span>
          <span v-else-if="table.visitId" class="table-note">{{ table.effectiveOrderCount }} commande(s) effective(s)<template v-if="table.openedAt"> · ouverte à {{ orderTime(table.openedAt) }}</template></span>
          <span v-else class="table-note">{{ table.active ? 'Aucune visite ouverte' : 'Table désactivée' }}</span>
          <span class="table-total">{{ euro(table.totalCents) }}</span>
          <span class="table-actions">
            <button class="secondary-button" :aria-pressed="tableFilter === table.tableId" :aria-label="`${tableFilter === table.tableId ? 'Afficher toutes les commandes' : 'Voir les commandes'} — ${table.tableName}`" @click="onTable(table.tableId)">{{ tableFilter === table.tableId ? 'Toutes les commandes' : 'Voir les commandes' }}</button>
            <button v-if="table.visitId" class="secondary-button" :disabled="!canAct" :aria-label="`Fermer la visite — ${table.tableName}`" @click="d.askClose(table)">Fermer la visite</button>
          </span>
        </div>
      </TableZones>
      <section v-if="closeTarget" ref="closePanel" class="pending-panel" tabindex="-1" aria-labelledby="close-title">
        <h3 id="close-title">Fermer la visite de {{ closeTarget.tableName }} ?</h3>
        <p>Total effectif : <strong>{{ euro(closeTarget.totalCents) }}</strong> · {{ closeTarget.effectiveOrderCount }} commande(s). La table redeviendra libre. Le serveur refuse la fermeture tant qu’une commande n’est ni servie ni annulée.</p>
        <div class="detail-actions"><button :disabled="!canAct" @click="d.confirmClose">{{ working ? 'Fermeture en cours…' : 'Confirmer la fermeture' }}</button><button class="secondary-button" :disabled="working" @click="d.abandonClose">Ne pas fermer</button></div>
      </section>
    </section>

    <div class="admin-layout">
      <section aria-labelledby="admin-orders-title">
        <div class="section-heading"><div><p class="eyebrow">Commandes</p><h2 id="admin-orders-title" ref="ordersHeading" tabindex="-1">{{ filteredTable ? `Commandes — ${filteredTable.tableName}` : 'Toutes les commandes' }}</h2></div></div>
        <div class="catalog-filters">
          <label><span>Statut</span><select :value="statusFilter" @change="onStatus"><option value="">Tous les statuts</option><option v-for="status in orderStatuses" :key="status" :value="status">{{ statusLabels[status] }}</option></select></label>
          <p v-if="filteredTable" class="muted filter-note">Filtre de table appliqué aux commandes déjà chargées. <button class="text-button" @click="d.setTableFilter(filteredTable.tableId)">Retirer le filtre</button></p>
        </div>
        <p v-if="!loading && !visibleOrders.length" class="empty-state">{{ stale ? 'Les commandes ne peuvent pas être chargées.' : 'Aucune commande pour ces critères.' }}</p>
        <ul class="order-list">
          <li v-for="row in visibleOrders" :key="row.id">
            <button class="order-row" :class="[`status-${row.status.toLowerCase()}`, { 'order-selected': selectedId === row.id }]" :aria-pressed="selectedId === row.id" :disabled="working" @click="d.select(row.id)">
              <span class="order-row-main"><strong>{{ row.tableName }}</strong><span class="order-status"><span aria-hidden="true">{{ statusIcons[row.status] }}</span> {{ statusLabels[row.status] }}</span></span>
              <span class="order-row-meta"><span>{{ orderTime(row.createdAt) }} · {{ row.itemCount }} unité(s), {{ row.lineCount }} ligne(s)</span><strong>{{ euro(row.totalCents) }}</strong></span>
            </button>
          </li>
        </ul>
        <button v-if="canLoadMore" class="secondary-button" :disabled="loadingMore || !online || authIssue !== 'none'" @click="d.loadMore">{{ loadingMore ? 'Chargement…' : 'Charger des commandes plus anciennes' }}</button>
        <p v-if="orders.length > 50" class="muted">Seules les 50 commandes les plus récentes sont actualisées automatiquement.</p>
      </section>
      <div>
        <p v-if="loadingDetail && !detail" class="empty-state" role="status">Chargement du détail…</p>
        <div v-else-if="detailError" class="alert-box" role="alert"><p>{{ detailError }}</p><button class="secondary-button" :disabled="!online" @click="d.retryDetail">Réessayer</button></div>
        <AdminOrderDetail v-else-if="detail" :key="detail.id" v-model:reason="cancelReason" :order="detail" :table-name="detailTable" :can-act="canAct && !loadingDetail" :working="working" :next-label="nextStep?.label ?? null" :cancellable="cancellable" :cancel-open="cancelOpen" :cancel-error="cancelError" @advance="d.advance" @open-cancel="d.openCancel" @abandon-cancel="d.abandonCancel" @confirm-cancel="d.confirmCancel" @close="d.closeDetail" />
        <p v-else class="empty-state">Sélectionnez une commande pour afficher son détail et son historique.</p>
      </div>
    </div>
  </main>
</template>
