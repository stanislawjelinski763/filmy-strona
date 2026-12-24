async function verifyUser(env, nick, token) {
  if (nick === 'ADMIN' && token === env.ADMIN_PASSWORD) return true;
  const user = await env.DB.prepare("SELECT password_hash FROM users WHERE nick = ?")
    .bind(nick)
    .first();
  return user && user.password_hash === token;
}

export async function onRequestPost({ request, env }) {
  try {
    const formData = await request.formData();
    const nick = formData.get('nick');
    const token = formData.get('token');

    const isAuthorized = await verifyUser(env, nick, token);
    if (!isAuthorized) {
      return new Response("Sesja wygasła lub brak autoryzacji", { status: 401 });
    }

    const action = formData.get('action');

    if (action === 'init') {
      const title = formData.get('title');
      const subtitles = formData.get('subtitles') || null;
      const res = await env.DB.prepare("INSERT INTO movies (title, author_nick, subtitles) VALUES (?, ?, ?)")
        .bind(title, nick, subtitles)
        .run();
      return Response.json({ movieId: res.meta.last_row_id });
    }

    if (action === 'chunk') {
      const movieId = formData.get('movieId');
      const partIndex = formData.get('partIndex');
      const file = formData.get('file');

      const tgForm = new FormData();
      tgForm.append('chat_id', env.TELEGRAM_CHAT_ID);
      tgForm.append('document', file, `part_${movieId}_${partIndex}.bin`);

      const TG_API = "https://" + "api.telegram.org/bot" + env.TELEGRAM_BOT_TOKEN;
      const tgRes = await fetch(`${TG_API}/sendDocument`, {
        method: 'POST',
        body: tgForm
      });
      const tgData = await tgRes.json();

      if (!tgData.ok) {
        return new Response(JSON.stringify(tgData), { status: 500 });
      }

      const fileId = tgData.result.document.file_id;

      await env.DB.prepare("INSERT INTO chunks (movie_id, part_index, file_id) VALUES (?, ?, ?)")
        .bind(movieId, partIndex, fileId)
        .run();

      return Response.json({ ok: true });
    }

    return new Response("Nieznana akcja", { status: 400 });
  } catch (err) {
    return new Response(err.message, { status: 500 });
  }
}
