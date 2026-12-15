export interface ScopedHome<Home> {
  readonly scope: string;
  readonly home?: Home;
}

/**
 * Keep home data attached to the account that loaded it. A new home object
 * arriving with the new scope is already owned by that account; an unchanged
 * object is still the previous account's data and must be hidden.
 */
export function reconcileScopedHome<Home>(input: {
  readonly nextScope: string;
  readonly nextHome: Home | undefined;
  readonly nextHomeScope: string | undefined;
}): ScopedHome<Home> {
  if (input.nextHome === undefined || input.nextHomeScope !== input.nextScope) {
    return { scope: input.nextScope };
  }
  return { scope: input.nextScope, home: input.nextHome };
}
