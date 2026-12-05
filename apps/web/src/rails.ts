import { cloak, privacyCash, type RailAdapter, type RailId } from '@nameless/rails'

export const RAILS: Record<RailId, RailAdapter> = { 'privacy-cash': privacyCash, cloak }
