const sent = new Set<string>();

/**
 * Sends what the viewer does not draw of a map to its own server, once per map and page load. Only for maps from
 * BeatSaver, undefined without their ID: other maps can be unpublished. Nothing about the viewer goes with it.
 */
export function vivifyReporter(mapId: string | undefined) {
  if (mapId === undefined) return undefined;
  return (messages: string[]) => {
    if (sent.has(mapId)) return;
    sent.add(mapId);
    void fetch(`${import.meta.env.BASE_URL}api/vivify-report`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // the default also sends the path and query of the page
      referrerPolicy: 'origin',
      credentials: 'omit',
      body: JSON.stringify({
        map: mapId,
        // errors can name addresses; the limits are the server's
        messages: messages
          .slice(0, 60)
          .map((message) => message.replace(/\b(?:https?|wss?|blob|file|data):[^\s'")]+/gi, '(address)').slice(0, 300)),
      }),
    }).catch(() => undefined);
  };
}
