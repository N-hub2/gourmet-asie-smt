<script setup lang="ts">
import { euro } from '../lib/waiter-orders'
import { noteLabel } from '../lib/order-notes'
import { orderTime, statusIcons, statusLabels, type OrderDetail } from '../lib/admin-orders'
const props = defineProps<{ order: OrderDetail; tableName: string; canAct: boolean; working: boolean; nextLabel: string | null; cancellable: boolean; cancelOpen: boolean; cancelError: string }>()
const emit = defineEmits<{ advance: []; openCancel: []; abandonCancel: []; confirmCancel: []; close: [] }>()
const reason = defineModel<string>('reason', { required: true })
const heading = ref<HTMLElement | null>(null), reasonField = ref<HTMLTextAreaElement | null>(null)
onMounted(() => { heading.value?.focus(); heading.value?.scrollIntoView({ block: 'start' }) })
watch(() => props.cancelOpen, async open => { if (open) { await nextTick(); reasonField.value?.focus() } })
</script>
<template>
  <section class="order-detail" aria-labelledby="order-detail-title">
    <div class="section-heading">
      <div><p class="eyebrow">{{ tableName }}</p><h2 id="order-detail-title" ref="heading" tabindex="-1">Détail de la commande</h2></div>
      <button class="secondary-button" :disabled="working" @click="emit('close')">Fermer le détail</button>
    </div>
    <p class="order-status" :class="`status-${order.status.toLowerCase()}`"><span aria-hidden="true">{{ statusIcons[order.status] }}</span> {{ statusLabels[order.status] }}</p>
    <p class="receipt-id">Référence : <code>{{ order.id }}</code></p>
    <p class="muted">Créée : {{ orderTime(order.createdAt) }}<template v-if="order.submittedAt"> · Envoyée : {{ orderTime(order.submittedAt) }}</template></p>
    <h3>Boissons</h3>
    <ul class="receipt-lines"><li v-for="item in order.items" :key="item.id"><span>{{ item.quantity }} × {{ item.productName }} · {{ item.variantName }} <small class="muted">({{ euro(item.unitPriceCents) }} l’unité)</small><small v-for="note in item.notes ?? []" :key="note.text" class="item-note">{{ noteLabel(note, item.quantity) }}</small></span><strong>{{ euro(item.unitPriceCents * item.quantity) }}</strong></li></ul>
    <p v-if="!order.items.length" class="muted">Aucune ligne enregistrée.</p>
    <p class="cart-total"><span>Montant historique de la commande</span><strong>{{ euro(order.totalCents) }}</strong></p>
    <p v-if="order.status === 'CANCELLED' || order.status === 'DRAFT'" class="muted">Cette commande ne compte pas dans le total de la table.</p>
    <h3>Historique</h3>
    <ol class="history-list"><li v-for="entry in order.history" :key="entry.id"><time :datetime="entry.createdAt">{{ orderTime(entry.createdAt) }}</time> — <strong>{{ statusLabels[entry.status] }}</strong><span v-if="entry.reason" class="history-reason">Motif : {{ entry.reason }}</span></li></ol>
    <p v-if="!order.history.length" class="muted">Aucun changement de statut enregistré.</p>
    <div v-if="nextLabel || cancellable" class="detail-actions">
      <button v-if="nextLabel" :disabled="!canAct || cancelOpen" @click="emit('advance')">{{ working && !cancelOpen ? 'Enregistrement…' : nextLabel }}</button>
      <button v-if="cancellable && !cancelOpen" class="danger-button" :disabled="!canAct" @click="emit('openCancel')">Annuler la commande</button>
    </div>
    <p v-else class="muted">{{ order.status === 'DRAFT' ? 'Un brouillon ne peut pas être modifié depuis ce tableau.' : 'Statut final : aucune action possible.' }}</p>
    <form v-if="cancelOpen" class="cancel-panel" aria-labelledby="cancel-title" @submit.prevent="emit('confirmCancel')">
      <h3 id="cancel-title">Annuler cette commande</h3>
      <p>L’annulation est définitive et le motif est conservé dans l’historique.</p>
      <label><span>Motif d’annulation</span><textarea ref="reasonField" v-model="reason" rows="3" maxlength="500" required :disabled="working" :aria-invalid="!!cancelError" aria-describedby="cancel-help" /></label>
      <p id="cancel-help" class="muted">De 1 à 500 caractères.</p>
      <p v-if="cancelError" class="alert-box" role="alert">{{ cancelError }}</p>
      <div class="detail-actions">
        <button class="danger-button" :disabled="!canAct">{{ working ? 'Annulation en cours…' : 'Confirmer l’annulation' }}</button>
        <button type="button" class="secondary-button" :disabled="working" @click="emit('abandonCancel')">Conserver la commande</button>
      </div>
    </form>
  </section>
</template>
