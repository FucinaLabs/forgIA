function roleLabel(role: { name: string; customName?: boolean }) {
  return role.customName
    ? role.name
    : (tryUseNuxtApp()?.$tx ?? ((value: string) => value))(role.name);
}
export function personRoleLabel(
  person: { isAdmin: boolean; isInstallationAdmin?: boolean },
  roles: { name: string; customName?: boolean }[],
) {
  const tx = tryUseNuxtApp()?.$tx ?? ((value: string) => value);
  if (person.isInstallationAdmin) return tx("Amministratore di ForgIA");
  if (person.isAdmin) return tx("Amministratore dell’organizzazione");
  return roles.map(roleLabel).join(", ") || tx("Utente");
}
