import { describe, expect, it } from "vitest";
import { draftRule, parseRule } from "./qualification";
import { matchesTopUpAmount, matchingTopUpTier, parseTopUpAmount, parseTopUpTiers } from "./top-up-amount";

const tier = (name: string, minimum: string, maximum: string | null) => ({
  name, minimum, maximum, productId: "p"+name, price: 500, poolActivityId: "pool"+name, perTransaction: 1, perMember: null,
});
const tiers = [tier("A","6600","11999"),tier("B","12000","19999"),tier("C","20000",null)];
const catalog = {
  products: tiers.map(t=>({id:t.productId,price:t.price})),
  pools: tiers.map(t=>({id:t.poolActivityId,name:t.name})),
};

describe("top-up qualification",()=>{
  it.each([[5000,null],[6600,"A"],[11999,"A"],[12000,"B"],[19999,"B"],[20000,"C"]])(
    "selects a single tier for %s",(principal,expected)=>{
      expect(matchingTopUpTier(tiers,principal)?.name??null).toBe(expected);
    });
  it("rejects inclusive overlap, overlapping open ends, descending limits, and tampered catalog prices",()=>{
    expect(parseTopUpTiers(tiers,catalog)).toEqual({tiers});
    expect(parseTopUpTiers([{...tiers[0],maximum:"12000"},tiers[1]],catalog)).toMatchObject({error:expect.stringMatching(/重疊/)});
    expect(parseTopUpTiers([{...tiers[0],maximum:null},tiers[1]],catalog)).toMatchObject({error:expect.stringMatching(/重疊/)});
    expect(parseTopUpTiers([{...tiers[0],maximum:"6599"}],catalog)).toHaveProperty("error");
    expect(parseTopUpTiers([{...tiers[0],price:1}],catalog)).toHaveProperty("error");
    expect(parseTopUpTiers([{...tiers[0],poolActivityId:"wrong"}],catalog)).toHaveProperty("error");
    expect(matchingTopUpTier([{...tiers[0],maximum:null},tiers[1]],12000)).toBeNull();
  });
  it("matches exact and minimum amount, rejects fractional or invalid input and keeps legacy disabled",()=>{
    const exact = {amountMode:"exact",value:"6300",maximum:null} as const;
    expect(matchesTopUpAmount(exact,6300)).toBe(true);
    expect(matchesTopUpAmount(exact,6301)).toBe(false);
    expect(matchesTopUpAmount({...exact,amountMode:"minimum"},6301)).toBe(true);
    expect(parseTopUpAmount({...exact,value:"1.25"})).toBeNull();
    const rule={...draftRule,mode:"automatic",conditions:[{kind:"top_up",...exact}]};
    expect(parseRule(rule,{},true)?.conditions).toEqual(rule.conditions);
    expect(parseRule(rule,{},false)).toBeNull();
  });
});
