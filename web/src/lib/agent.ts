// `id` keeps any user object assignable (all-optional types reject unrelated shapes).
type Actor =
  { id?: string; isService?: boolean; identityKind?: 'person' | 'service' } | null | undefined;

/** True for a service identity, from either the public or the admin marker. */
export function isAgent(user: Actor): boolean {
  return user?.isService === true || user?.identityKind === 'service';
}
