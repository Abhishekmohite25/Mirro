import type { Role } from './types.js';

export function canRead(role: Role | null | undefined): boolean {
  return role === 'owner' || role === 'editor' || role === 'commenter' || role === 'viewer';
}

export function canEdit(role: Role | null | undefined): boolean {
  return role === 'owner' || role === 'editor';
}

export function canComment(role: Role | null | undefined): boolean {
  return role === 'owner' || role === 'editor' || role === 'commenter';
}

export function canTriggerAiEdit(role: Role | null | undefined): boolean {
  return role === 'owner' || role === 'editor';
}

export function canTriggerAiCritique(role: Role | null | undefined): boolean {
  return role === 'owner' || role === 'editor' || role === 'commenter';
}

export function canManageVersions(role: Role | null | undefined): boolean {
  return role === 'owner' || role === 'editor';
}

export function canManageBoard(role: Role | null | undefined): boolean {
  return role === 'owner';
}
