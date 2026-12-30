import {test} from "node:test"
import assert from "node:assert/strict"
import {Diagnostics} from "../src/language-core.ts"

test("group and filter diagnostics, replace on update and clear on project change",()=>{
  const store=new Diagnostics()
  store.select("one")
  const item={line:1,column:2,message:"Fehlender Wert",severity:"error" as const}
  const report={projectPath:"one",path:"src/a.ts",items:[item]}
  store.update(report)
  store.update({...report,path:"b.rs",items:[{...item,severity:"warning"}]})
  assert.deepEqual([...store.matches(" WERT ","warning").keys()],["b.rs"])
  assert.deepEqual(store.matches("SRC","").get(report.path),[item])
  store.update({...report,items:[]})
  assert.equal(store.files.size,1)
  store.statuses.set("rust","bereit")
  store.select("two")
  store.update(report)
  assert.equal(store.files.size+store.statuses.size,0)
})
