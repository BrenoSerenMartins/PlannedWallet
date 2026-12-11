import { demoMode } from './demo-mode';

export const demoWorkspaceId = '00000000-0000-4000-8000-000000000100';
let selectedWorkspaceId: string | null = demoMode ? demoWorkspaceId : null;
let selectedRole: string = 'owner';
export function setRequestWorkspace(id: string | null, role = 'owner') {
  if (selectedWorkspaceId === id && selectedRole === role) return;
  selectedRole = role;
  selectedWorkspaceId = id;
  if (typeof window !== 'undefined')
    window.dispatchEvent(new Event('plannedwallet:workspace-changed'));
}
export function getRequestWorkspace() {
  return selectedWorkspaceId;
}

export function getRequestWorkspaceRole() {
  return selectedRole;
}
