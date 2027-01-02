import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Card } from "@/ui/Card";
import { Label } from "./Label";
import icon from "./icon.svg";

function App() {
  const [count, setCount] = useState(0);
  return <Card<number> value={count} onClick={event => {
    event.currentTarget.disabled = true;
    setCount(n => n + 1);
  }}><Label /><img src={icon} alt="" /></Card>;
}
createRoot(document.body).render(<App />);
