// A refused write's message, with the server's detail as a list: for a refused publish, one item per failing
// publish_gate() check, worded by SQL (never a sentence built from them).

export type ApiError = { error?: { message?: string; detail?: string[] } };

export type ShownError = { message: string; detail: string[] };

/** The error to show for a failed response (or a network failure, when `res` is null). */
export const errorOf = async (res: Response | null, fallback: string): Promise<ShownError> => {
  if (!res) return { message: 'The request did not reach the server. Try again.', detail: [] };
  const body = (await res.json().catch(() => ({}))) as ApiError;
  return { message: body.error?.message ?? fallback, detail: body.error?.detail ?? [] };
};

export const ErrorList = ({ error }: { error: ShownError | null }) =>
  error ? (
    <div className="error" role="alert">
      {error.message}
      {error.detail.length > 0 && (
        <ul className="fails">
          {error.detail.map((d) => (
            <li key={d}>{d}</li>
          ))}
        </ul>
      )}
    </div>
  ) : null;
