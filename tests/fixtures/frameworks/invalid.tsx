import { Card } from "@/ui/Card";
import { Missing } from "./absent";
const missing = <Card<number> onClick={() => {}}>text</Card>;
const wrong = <Card<number> value="bad" onClick={() => {}}>text</Card>;
const unknown = <unknownwidget />;
const count: number = "wrong";
const child = <Card<number> value={1} onClick={() => {}} />;
