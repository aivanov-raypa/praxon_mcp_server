/**
 * Pull request merging. It is the only write call on the code and uses its OWN token
 * (GITHUB_MERGE_TOKEN, fine-grained: Pull requests and Contents write), distinct from the read one and the one that launches agents.
 * The merge is tied to the SHA the user saw: if the branch changes afterwards, GitHub rejects with 409.
 */
export class GithubMergeError extends Error {}

const REPO = /^[\w.-]+\/[\w.-]+$/;

export class HttpGithubMerger {
  #token;
  #fetch;
  #method;

  constructor({ token, method = 'squash', fetchImpl = fetch }) {
    this.#token = token;
    this.#method = method;
    this.#fetch = fetchImpl;
  }

  async #baseOf(repo, number) {
    let res;
    try {
      res = await this.#fetch(`https://api.github.com/repos/${repo}/pulls/${number}`, {
        headers: { Authorization: `Bearer ${this.#token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      throw new GithubMergeError(`No he podido conectar con GitHub (${err.message}).`);
    }
    if (!res.ok) throw new GithubMergeError(`No he podido comprobar la rama destino (GitHub ha respondido ${res.status}). No se fusiona.`);
    const data = await res.json().catch(() => ({}));
    return data?.base?.ref ?? null;
  }

  async mergePull({ repo, number, sha, titulo, allowedBases }) {
    if (!REPO.test(repo ?? '') || !Number.isInteger(number) || !/^[0-9a-f]{40}$/.test(sha ?? '')) {
      throw new GithubMergeError('Datos de fusión no válidos.');
    }
    //  Last safeguard: the target branch is re-read right before merging (someone may have changed it after the review).
    if (Array.isArray(allowedBases) && !allowedBases.includes('*')) {
      const base = await this.#baseOf(repo, number);
      if (!allowedBases.includes(base)) throw new GithubMergeError(baseNoPermitida(base, allowedBases));
    }
    let res;
    try {
      res = await this.#fetch(`https://api.github.com/repos/${repo}/pulls/${number}/merge`, {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${this.#token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ sha, merge_method: this.#method, commit_title: titulo ? String(titulo).slice(0, 200) : undefined }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      throw new GithubMergeError(`No he podido conectar con GitHub (${err.message}).`);
    }
    if (res.status === 409) throw new GithubMergeError('La rama ha cambiado desde que la revisaste. Vuelve a revisar el diff.');
    if (res.status === 405) throw new GithubMergeError('GitHub no permite fusionar ahora (conflictos o reglas de la rama).');
    if (res.status === 401 || res.status === 403 || res.status === 404) throw new GithubMergeError('El token de fusión no es válido o no tiene permiso en este repositorio.');
    if (!res.ok) throw new GithubMergeError(`GitHub ha respondido ${res.status} al fusionar.`);
    const data = await res.json().catch(() => ({}));
    return { fusionado: data.merged !== false, sha: data.sha ?? null };
  }

  /** Closes a pull request without merging it (PATCH state=closed). Same token as the merge: Pull requests write. */
  async closePull({ repo, number }) {
    if (!REPO.test(repo ?? '') || !Number.isInteger(number)) throw new GithubMergeError('Datos de cierre no válidos.');
    let res;
    try {
      res = await this.#fetch(`https://api.github.com/repos/${repo}/pulls/${number}`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${this.#token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ state: 'closed' }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      throw new GithubMergeError(`No he podido conectar con GitHub (${err.message}).`);
    }
    if (res.status === 401 || res.status === 403 || res.status === 404) throw new GithubMergeError('El token no es válido o no tiene permiso para cerrar pull requests en este repositorio.');
    if (!res.ok) throw new GithubMergeError(`GitHub ha respondido ${res.status} al cerrar el pull request.`);
    return { cerrado: true };
  }
}

export const baseNoPermitida = (base, permitidas) =>
  `El pull request apunta a «${base ?? 'desconocida'}» y Praxon solo fusiona en: ${permitidas.join(', ')}. Cámbialo a una de esas ramas o fusiónalo tú en GitHub.`;

export class FakeGithubMerger {
  merged = [];
  failNext = null;
  /** "Real" target branch at merge time (to test the final check). Null = not checked. */
  base = null;

  async mergePull(args) {
    if (this.base !== null && Array.isArray(args.allowedBases) && !args.allowedBases.includes('*') && !args.allowedBases.includes(this.base)) {
      throw new GithubMergeError(baseNoPermitida(this.base, args.allowedBases));
    }
    if (this.failNext) {
      const m = this.failNext;
      this.failNext = null;
      throw new GithubMergeError(m);
    }
    this.merged.push(args);
    return { fusionado: true, sha: 'f'.repeat(40) };
  }

  closed = [];
  async closePull(args) {
    if (this.failNext) {
      const m = this.failNext;
      this.failNext = null;
      throw new GithubMergeError(m);
    }
    this.closed.push(args);
    return { cerrado: true };
  }
}
