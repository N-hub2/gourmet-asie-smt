<script setup lang="ts">
import { euro, type OrderReceipt } from '../lib/waiter-orders'
import { noteLabel } from '../lib/order-notes'
const props = defineProps<{ receipt: OrderReceipt }>()
const emit = defineEmits<{ displayed: [id: string] }>()
const panel = ref<HTMLElement | null>(null)
let frame = 0, alive = true
function acknowledge() {
  cancelAnimationFrame(frame)
  if (document.visibilityState === 'hidden') return
  frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => {
    const bounds = panel.value?.getBoundingClientRect()
    if (alive && document.visibilityState !== 'hidden' && panel.value?.isConnected && bounds && bounds.top >= 0 && bounds.top < innerHeight - 100) emit('displayed', props.receipt.id)
  }) })
}
onMounted(() => {
  panel.value?.focus(); panel.value?.scrollIntoView({ block: 'start' }); acknowledge()
  document.addEventListener('visibilitychange', acknowledge); window.addEventListener('scroll', acknowledge, { passive: true })
})
onUnmounted(() => { alive = false; cancelAnimationFrame(frame); document.removeEventListener('visibilitychange', acknowledge); window.removeEventListener('scroll', acknowledge) })
const statuses = { SUBMITTED: 'Envoyée', PREPARING: 'En préparation', READY: 'Prête', SERVED: 'Servie', CANCELLED: 'Annulée', DRAFT: 'Brouillon' }
</script>
<template>
  <section ref="panel" class="receipt-panel" tabindex="-1" aria-labelledby="receipt-title" role="status">
    <div class="receipt-icon" aria-hidden="true">✓</div><p class="eyebrow">Confirmation du serveur</p><h2 id="receipt-title">Commande enregistrée</h2>
    <p>Statut : <strong>{{ statuses[receipt.status] }}</strong></p>
    <p class="receipt-id">Référence : <code>{{ receipt.id }}</code></p>
    <ul class="receipt-lines"><li v-for="item in receipt.items" :key="item.id"><span>{{ item.quantity }} × {{ item.productName }} · {{ item.variantName }}<small v-for="note in item.notes ?? []" :key="note.text" class="item-note">{{ noteLabel(note, item.quantity) }}</small></span><strong>{{ euro(item.unitPriceCents * item.quantity) }}</strong></li></ul>
    <p class="cart-total"><span>Montant historique de la commande</span><strong>{{ euro(receipt.totalCents) }}</strong></p>
    <p v-if="receipt.status === 'CANCELLED'">Cette commande est annulée et ne compte pas dans le total actif de la table.</p>
  </section>
</template>
