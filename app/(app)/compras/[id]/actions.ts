"use server";

import { z } from "zod";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getCurrentFamilyContext } from "@/lib/family";
import { addLooseItem as addLooseItemService } from "@/lib/services/compras";

export type ActionResult = { error?: string; success?: boolean; id?: string };

export async function deleteShoppingList(listId: string): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.from("shopping_lists").delete().eq("id", listId);

  if (error) return { error: "No se pudo eliminar la lista." };

  revalidatePath("/compras");
  revalidatePath("/");
  redirect("/compras");
}

const renameListSchema = z.object({
  name: z.string().trim().min(1, "El nombre no puede estar vacío.").max(80),
});

export async function renameShoppingList(
  _prev: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const listId = formData.get("list_id");
  if (typeof listId !== "string" || !listId) return { error: "Lista inválida." };

  const parsed = renameListSchema.safeParse({ name: formData.get("name") });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Datos inválidos." };
  }

  const supabase = await createClient();
  const { error } = await supabase
    .from("shopping_lists")
    .update({ name: parsed.data.name })
    .eq("id", listId);

  if (error) return { error: "No se pudo renombrar la lista." };

  revalidatePath(`/compras/${listId}`);
  revalidatePath(`/compras/${listId}/comprar`);
  revalidatePath("/compras");
  revalidatePath("/");
  return { success: true };
}

// Las tres acciones de edición de ítems (cantidad, borrar, producto
// suelto) no revalidan: la pantalla ya muestra el cambio en su estado
// local (update optimista, como el modo supermercado), y un
// `revalidatePath` haría que el servidor re-renderice toda la página antes
// de responder. `list-editor.tsx` refresca en segundo plano.
export async function updateItemQuantity(itemId: string, quantity: number): Promise<ActionResult> {
  if (!(quantity > 0)) return { error: "La cantidad debe ser mayor a 0." };

  const supabase = await createClient();
  const { error } = await supabase
    .from("shopping_list_items")
    .update({ quantity })
    .eq("id", itemId);

  if (error) return { error: "No se pudo actualizar la cantidad." };
  return { success: true };
}

/**
 * Cambia la unidad de un producto de la lista ("un" → "kg"), para cargar
 * por peso lo que se compra por peso sin borrarlo y volver a agregarlo.
 * Solo la lista: la plantilla no cambia (snapshot, regla 1 de la Fase 1).
 */
export async function updateItemUnit(itemId: string, unit: string): Promise<ActionResult> {
  const value = unit.trim();
  if (!value) return { error: "La unidad no puede quedar vacía." };
  if (value.length > 20) return { error: "La unidad es demasiado larga." };

  const supabase = await createClient();
  const { error } = await supabase
    .from("shopping_list_items")
    .update({ unit: value })
    .eq("id", itemId);

  if (error) return { error: "No se pudo actualizar la unidad." };
  return { success: true };
}

export async function deleteListItem(itemId: string): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase.from("shopping_list_items").delete().eq("id", itemId);

  if (error) return { error: "No se pudo eliminar el producto." };
  return { success: true };
}

const looseItemSchema = z.object({
  name: z.string().trim().min(1, "El nombre es obligatorio."),
  category_id: z.string().uuid().nullable(),
  category_name: z.string().nullable(),
  quantity: z.coerce.number().positive("La cantidad debe ser mayor a 0."),
  unit: z.string().trim().min(1),
});

export async function addLooseItem(
  _prev: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const listId = formData.get("list_id");
  if (typeof listId !== "string" || !listId) return { error: "Lista inválida." };

  const categoryId = formData.get("category_id");
  const parsed = looseItemSchema.safeParse({
    name: formData.get("name"),
    category_id: categoryId && categoryId !== "none" ? categoryId : null,
    category_name: formData.get("category_name") || null,
    quantity: formData.get("quantity") || 1,
    unit: formData.get("unit") || "un",
  });

  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Datos inválidos." };
  }

  const context = await getCurrentFamilyContext();
  if (!context) return { error: "No se encontró tu familia." };

  const supabase = await createClient();
  const result = await addLooseItemService(
    supabase,
    { familyId: context.family.id, memberId: context.member.id },
    {
      listId,
      name: parsed.data.name,
      categoryId: parsed.data.category_id,
      categoryName: parsed.data.category_name,
      quantity: parsed.data.quantity,
      unit: parsed.data.unit,
    },
  );

  if (!result.ok) return { error: result.error };
  return { success: true, id: result.id };
}

const addToTemplateSchema = z.object({
  template_id: z.string().uuid(),
  name: z.string().trim().min(1),
  category_id: z.string().uuid().nullable(),
  quantity: z.coerce.number().positive(),
  unit: z.string().trim().min(1),
});

export async function addItemToTemplate(
  _prev: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const categoryId = formData.get("category_id");
  const parsed = addToTemplateSchema.safeParse({
    template_id: formData.get("template_id"),
    name: formData.get("name"),
    category_id: categoryId && categoryId !== "none" ? categoryId : null,
    quantity: formData.get("quantity") || 1,
    unit: formData.get("unit") || "un",
  });

  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Datos inválidos." };
  }

  const context = await getCurrentFamilyContext();
  if (!context) return { error: "No se encontró tu familia." };

  const supabase = await createClient();

  const { data: last } = await supabase
    .from("template_items")
    .select("sort_order")
    .eq("template_id", parsed.data.template_id)
    .order("sort_order", { ascending: false })
    .limit(1)
    .maybeSingle();

  const { error } = await supabase.from("template_items").insert({
    template_id: parsed.data.template_id,
    family_id: context.family.id,
    name: parsed.data.name,
    category_id: parsed.data.category_id,
    default_quantity: parsed.data.quantity,
    unit: parsed.data.unit,
    sort_order: (last?.sort_order ?? 0) + 1,
  });

  if (error) {
    if (error.code === "23505") {
      return { error: "Ya existe un producto con ese nombre en esa plantilla." };
    }
    return { error: "No se pudo agregar el producto a la plantilla." };
  }

  return { success: true };
}
