export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const movieId = url.searchParams.get('id');

  if (movieId) {
    const { results } = await env.DB.prepare(
      "SELECT file_id FROM chunks WHERE movie_id = ? ORDER BY part_index ASC"
    ).bind(movieId).all();
    return Response.json(results);
  }

  const { results } = await env.DB.prepare(
    "SELECT id, title, author_nick, created_at FROM movies ORDER BY id DESC"
  ).all();
  return Response.json(results);
}

// Usuwanie filmu (tylko dla Głównego Admina)
export async function onRequestDelete({ request, env }) {
  const url = new URL(request.url);
  const movieId = url.searchParams.get('id');
  const adminToken = request.headers.get('X-Admin-Token');

  if (adminToken !== env.ADMIN_PASSWORD) {
    return new Response("Brak uprawnień administratora", { status: 403 });
  }

  await env.DB.prepare("DELETE FROM chunks WHERE movie_id = ?").bind(movieId).run();
  await env.DB.prepare("DELETE FROM movies WHERE id = ?").bind(movieId).run();
  
  return Response.json({ ok: true });
}
