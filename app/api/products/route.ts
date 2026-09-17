import { jsonNoStore } from "@/lib/apiResponse";
import { prisma } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { hasPermission } from "@/lib/permissions";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return jsonNoStore({ products: [] }, { status: 401 });
  if (!(await hasPermission(user.id, "products", "view"))) return jsonNoStore({ products: [] }, { status: 403 });
  const products = await prisma.product.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, unit: true } });
  return jsonNoStore({ products });
}
