/**
 * Turn a driver or server error into one sentence for the admin screen (R2.15). The sentence
 * never carries the connection string: every message is scrubbed of the full string and of the
 * password before it leaves this module.
 */

interface ConnectionTarget {
  host: string;
  port: string;
  database: string;
  password: string;
}

export function connectionTarget(connectionString: string): ConnectionTarget {
  const url = new URL(connectionString);
  return {
    host: url.hostname,
    port: url.port || '5432',
    database: decodeURIComponent(url.pathname.replace(/^\//, '')),
    password: decodeURIComponent(url.password),
  };
}

/** `host:port/database`, the only part of a connection string a message may show. */
export function describeTarget(connectionString: string): string {
  const { host, port, database } = connectionTarget(connectionString);
  return database ? `${host}:${port}/${database}` : `${host}:${port}`;
}

function scrub(message: string, connectionString: string): string {
  let out = message.replaceAll(connectionString, '[connection string]');
  const { password } = connectionTarget(connectionString);
  if (password.length > 0) out = out.replaceAll(password, '[password]');
  return out;
}

function errorCode(error: unknown): string | undefined {
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sentence(text: string): string {
  const trimmed = text.trim().replace(/\.$/, '');
  return `${trimmed.charAt(0).toUpperCase()}${trimmed.slice(1)}.`;
}

/** Postgres SQLSTATE codes the connector gives a dedicated sentence. */
const SQLSTATE_AUTHENTICATION = new Set(['28000', '28P01']);
const SQLSTATE_UNDEFINED = new Set(['3D000', '42P01', '42703', '42501', '3F000']);

export function describeFailure(
  error: unknown,
  options: { connectionString: string; statementTimeoutMs: number },
): string {
  const { connectionString, statementTimeoutMs } = options;
  const code = errorCode(error);
  const message = scrub(errorMessage(error), connectionString);
  const target = describeTarget(connectionString);

  switch (code) {
    case 'ECONNREFUSED':
      return sentence(
        `Connection refused at ${target}; check that the database accepts connections from this host`,
      );
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return sentence(`The host ${connectionTarget(connectionString).host} could not be resolved`);
    case 'ETIMEDOUT':
    case 'CONNECT_TIMEOUT':
      return sentence(`Connecting to ${target} timed out`);
    case 'ECONNRESET':
    case 'CONNECTION_CLOSED':
    case 'CONNECTION_DESTROYED':
      return sentence(`The connection to ${target} was closed before the query finished`);
    case '57014':
      return sentence(`The query exceeded the statement timeout of ${statementTimeoutMs} ms`);
    case '25006':
      return sentence(
        'The query attempted to modify data; the connector only runs read-only statements',
      );
    case '42601':
      return sentence(`The query is not valid SQL: ${message}`);
    default:
      break;
  }
  if (code !== undefined && SQLSTATE_AUTHENTICATION.has(code)) {
    return sentence('Authentication failed: the database rejected the user name or password');
  }
  if (code !== undefined && SQLSTATE_UNDEFINED.has(code)) {
    return sentence(message);
  }
  if (code !== undefined && /^[0-9A-Z]{5}$/.test(code)) {
    return sentence(`Database error ${code}: ${message}`);
  }
  return sentence(message || 'The connection failed for an unknown reason');
}
