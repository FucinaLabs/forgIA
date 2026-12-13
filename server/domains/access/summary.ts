import { fail } from "../../lib/security";
export async function userAccessSummary(_actorId: string, _personId: string) {
  fail(
    410,
    "Le capability personali sono state rimosse. Usa la gestione dei ruoli.",
  );
}
