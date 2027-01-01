import test from 'node:test'
import assert from 'node:assert/strict'
import { matrix, overlap, contrast, verdict } from '../scripts/gui-audit.mjs'

test('56 Kombinationen mit je 19 unabhängigen GUI-Zuständen', () => {
  const cases = matrix(['--full'])
  const groups = new Map<string, Set<string>>()
  for (const {viewport,theme,zoom,scenario,status,findings,screenshot} of cases) {
    const key = [viewport.width,viewport.height,theme,zoom].join('/')
    if (!groups.has(key)) groups.set(key,new Set())
    groups.get(key)!.add(scenario)
    assert.equal(status,'not-run')
    assert.deepEqual(findings,[])
    assert.equal(screenshot,null)
  }
  assert.equal(groups.size,56)
  assert.equal(cases.length,56*19)
  for (const group of groups.values()) assert.equal(group.size,19)
})

test('Schnelllauf und gezielte Wiederholung, auch mit reduzierter Bewegung', () => {
  assert.equal(matrix().length,16)
  const [a,b,...rest] = matrix(['--full','--size=640x400','--theme=dark',
    '--zoom=125,200,125','--scenario=approval','--reduced'])
  assert.deepEqual(a.viewport,{width:640,height:400})
  assert.equal(a.reduced,true)
  assert.equal(a.theme,'dark')
  assert.equal(a.scenario,'approval')
  assert.deepEqual([a.zoom,b.zoom],[125,200])
  assert.equal(rest.length,0)
  assert.notEqual(a.findings,b.findings)
})

test('Unbekannte Werte dürfen keine leere grüne Prüfung erzeugen', () => {
  for (const arg of ['--zoom=175','--scenario=login','--size=1x1','--theme=auto','--unknown'])
    assert.throws(()=>matrix([arg]),/ungültig|Unbekannte/)
})

test('Kontrast nach relativer Leuchtdichte einschließlich sRGB-Grenzfall', () => {
  const white=[255,255,255]
  assert.equal(contrast(white,white),1)
  assert.equal(contrast([0,0,0],white),21)
  assert.ok(contrast(white,[118,118,118])>4.5)
  assert.ok(contrast([119,119,119],white)<4.5)
})

test('Kantenkontakt und Rundungstoleranz auf beiden Achsen', () => {
  const box={left:0,top:0,right:30,bottom:30}
  assert.equal(overlap(box,{...box,left:30}),false)
  assert.equal(overlap(box,{...box,top:28}),false)
  assert.equal(overlap(box,{...box,left:26,top:26}),true)
})

test('Ohne Bild oder mit fehlender Komponente niemals bestanden', () => {
  const shot='tmp.png'
  assert.equal(verdict([],null),'blocked')
  assert.equal(verdict([{severity:'review'}],shot),'passed')
  assert.equal(verdict([{severity:'error'}],shot),'failed')
  assert.equal(verdict([{severity:'blocked'},{severity:'error'}],shot),'blocked')
})
