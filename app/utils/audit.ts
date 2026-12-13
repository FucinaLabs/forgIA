import { globalCapabilityCatalog } from "../../shared/access/catalog";
import { clientCapabilityCatalog } from "../../shared/access/clients";
import { projectCapabilityCatalog } from "../../shared/access/projects";
const capabilities = [
  ...globalCapabilityCatalog,
  ...clientCapabilityCatalog,
  ...projectCapabilityCatalog,
];
export function auditCapabilityLabel(
  id: string,
  tx: (message: string) => string,
) {
  return tx(
    capabilities.find((capability) => capability.id === id)?.label || id,
  );
}
