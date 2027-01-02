import type { ReactNode, MouseEventHandler } from "react";
import styles from "./Card.module.css";

type Props<T> = { value: T; children: ReactNode; onClick: MouseEventHandler<HTMLButtonElement> };

export function Card<T>({ value, children, onClick }: Props<T>) {
  return <button className={styles.card} onClick={onClick}>{String(value)}{children}</button>;
}
