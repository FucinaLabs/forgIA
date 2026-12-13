import type { z } from "zod";
import type {
  favoriteMutationSchema,
  favoriteResourceTypeSchema,
} from "../schemas/favorites";

export type FavoriteResourceType = z.infer<typeof favoriteResourceTypeSchema>;
export type FavoriteMutationInput = z.infer<typeof favoriteMutationSchema>;

export interface FavoriteItem {
  type: FavoriteResourceType;
  id: string;
  name: string;
  clientName: string | null;
  createdAt: string;
}

export interface FavoriteList {
  items: FavoriteItem[];
}
