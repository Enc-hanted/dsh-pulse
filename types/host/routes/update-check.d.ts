/**
 * `GET /pulse/update-check` — the settings page's manual version check: the
 * plugin's ONLY outbound network call, run only when the user presses the
 * button (nothing schedules it), with the best-effort remote card probe.
 * Split out of src/index.js (R1-1) — pure move, no behavior change.
 *
 * Injected dependencies (`deps`): `cardSource` — the effective stored-card
 * source URL resolved by the caller at request time.
 *
 * @module
 */
/**
 * This is the ONLY outbound network call dsh-pulse makes, and it runs only
 * when the user presses the button: nothing schedules it, there is no timer
 * and no probe at load. The registry lookup happens host-side so the browser
 * never issues a cross-origin request, and a failure is reported as data
 * (`ok:false`) rather than an HTTP error, so the panel can render it as one
 * of its outcome states. The published version is compared client-side
 * against the bundle's own `DP_BUILD`.
 *
 * @param {{cardSource: string}} deps - injected handler dependencies.
 * @param {any} req - node request.
 * @param {any} res - node response.
 */
export declare function serveUpdateCheck(deps: {
    cardSource: string;
}, req: any, res: any): Promise<void>;
