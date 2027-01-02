import Link from "next/link";
import styles from "./src/ui/Card.module.css";
export default function Page() {
  return <Link href="/" className={styles.card}>Home</Link>;
}
