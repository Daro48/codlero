import {test} from "node:test"
import assert from "node:assert/strict"
import {positions,validChanges,checkDependencyLimits} from "../src/language-client-utils.ts"

test("count Next.js resolution probes separately from loaded dependencies",()=>{
  assert.doesNotThrow(()=>checkDependencyLimits(9944,879))
  assert.doesNotThrow(()=>checkDependencyLimits(24000,6000))
  assert.throws(()=>checkDependencyLimits(24001,1),/Suchpfade/)
  assert.throws(()=>checkDependencyLimits(9944,6001),/Typabhängigkeiten/)
})

test("UTF-16 offsets and mixed line endings",()=>{
  const locate=positions("😃\r\nα\rβ\n")
  assert.deepEqual(locate(2),{line:1,column:3})
  assert.deepEqual(locate(4),{line:2,column:1})
  assert.deepEqual(locate(8),{line:4,column:1})
})

test("reject the entire edit on stale versions, overlaps and malformed ranges",()=>{
  const a={path:"a.ts",start:0,length:2,newText:"x",version:"1"}
  const b={...a,start:4}
  assert.ok(validChanges("ab\r\ncd","1",[b,a]))
  for(const change of [{version:"2"},{start:1},{start:3},{start:NaN},{length:-1},{length:3}])
    assert.equal(validChanges("ab\r\ncd","1",[a,{...b,...change}]),false)
})
