export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const fileId = url.searchParams.get('file_id');
  if (!fileId) return new Response("Brak file_id", { status: 400 });

  const fileRes = await fetch(`https://telegram.org{env.TELEGRAM_BOT_TOKEN}/getFile?file_id=${fileId}`);
  const fileData = await fileRes.json();

  if (!fileData.ok) {
    return new Response("Błąd pobierania z Telegrama", { status: 500 });
  }

  const filePath = fileData.result.file_path;
  const downloadRes = await fetch(`https://telegram.org{env.TELEGRAM_BOT_TOKEN}/${filePath}`);
  
  return new Response(downloadRes.body, {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Cache-Control': 'public, max-age=31536000'
    }
  });
}
