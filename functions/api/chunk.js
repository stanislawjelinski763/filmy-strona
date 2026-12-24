export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const fileId = url.searchParams.get('file_id');
  if (!fileId) return new Response("Brak file_id", { status: 400 });

  const TG_API = "https://" + "api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN;
  const TG_FILE_API = "https://" + "api.telegram.org/file/bot" + env.TELEGRAM_BOT_TOKEN;

  const fileRes = await fetch(`${TG_API}/getFile?file_id=${fileId}`);
  const fileData = await fileRes.json();

  if (!fileData.ok) {
    return new Response("Błąd pobierania z Telegrama", { status: 500 });
  }

  const filePath = fileData.result.file_path;
  const downloadRes = await fetch(`${TG_FILE_API}/${filePath}`);
  
  return new Response(downloadRes.body, {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Cache-Control': 'public, max-age=31536000'
    }
  });
}
