/*
 * Instances: a game set up by another launcher (Prism, MultiMC), with a version of its own and its own game directory.
 *
 *   ikvmcraft/versions/<id>/version.json, client.jar     its components merged into one version, as any version is kept
 *   ikvmcraft/instances/<id>/minecraft/                  its game directory
 *
 * ?instance=<id> plays one. The page is loaded for it, since the runtime starts in the game's directory.
 */

/** The instance this page is for. */
export function currentInstance(): string | undefined {
	const id = new URLSearchParams(location.search).get("instance")?.trim();
	return id && !/[/\\]|^\.+$/.test(id) ? id : undefined;
}

/** Its game directory in OPFS, or the one all versions without an instance share. */
export function gameDirectory(): string {
	const id = currentInstance();
	return id ? `ikvmcraft/instances/${id}/minecraft` : "minecraft";
}
