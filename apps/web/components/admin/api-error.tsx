import styles from './admin.module.css';

export interface ApiErrorProps {
  message: string;
  issues?: { path: string; message: string }[];
}

/** The API's error message and, for validation failures, each issue next to its path (R1.37). */
export function ApiErrorNotice({ message, issues = [] }: ApiErrorProps) {
  return (
    <div role="alert" className={styles.alert} data-testid="api-error">
      <strong>{message}</strong>
      {issues.length > 0 ? (
        <ul>
          {issues.map((i, n) => (
            <li key={`${i.path}-${n}`}>
              <code>{i.path || '(root)'}</code>: {i.message}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
