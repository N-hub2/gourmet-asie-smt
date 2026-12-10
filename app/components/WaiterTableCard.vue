<script setup lang="ts">
import type { TableOverview } from '../../shared/types/management-read'
import { euro } from '../lib/waiter-orders'
defineProps<{ table: TableOverview['tables'][number]; disabled: boolean }>()
defineEmits<{ select: [] }>()
const icon = { Libre: '✓', Occupée: '●', 'À vérifier': '⚠' }
</script>
<template>
  <button class="table-card" :class="{ 'table-inactive': !table.active, 'table-free': table.active && table.displayStatus === 'Libre', 'table-occupied': table.active && table.displayStatus === 'Occupée', 'table-review': table.active && table.needsReview }" :disabled="disabled || !table.active" :aria-label="`${table.tableName} — ${table.active ? table.displayStatus : 'Indisponible'}`" @click="$emit('select')">
    <span class="table-card-top"><strong>{{ table.tableName }}</strong><span aria-hidden="true">{{ table.active ? icon[table.displayStatus] : '⊘' }}</span></span>
    <span class="status-label">{{ table.active ? table.displayStatus : 'Indisponible' }}</span>
    <TableSeats :name="table.tableName" />
    <span v-if="!table.active" class="table-note">Table désactivée</span>
    <span v-else-if="table.needsReview" class="table-note">Aucune commande effective depuis 2 min ou plus</span>
    <span v-else class="table-note">{{ table.visitId ? `${table.effectiveOrderCount} commande(s) effective(s)` : 'Ouvrir une visite' }}</span>
    <span class="table-total">{{ euro(table.totalCents) }}</span>
  </button>
</template>
