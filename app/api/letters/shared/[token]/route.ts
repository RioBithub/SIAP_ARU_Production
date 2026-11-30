import { getSharedLetterFile } from "@/lib/letter-sheet-data";
import { readStoredFile, safeFilename } from "@/lib/upload";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; sandbox",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

export async function GET(_: Request, { params }: { params: { token: string } }) {
  try {
    const file = await getSharedLetterFile(params.token);
    if (file) {
      const data = await readStoredFile(file.storage_path, Boolean(file.is_compressed));
      return new Response(data, { headers: { ...headers, "Content-Type": "application/octet-stream",
        "Content-Disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(safeFilename(file.original_name)),
      } });
    }
  } catch {
    // An unavailable file must not expose its internal storage path.
  }
  return new Response("Tautan unduhan tidak tersedia.", { status: 404, headers });
}
