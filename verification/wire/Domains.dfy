datatype Domain = Approve | Members | Invitation | Ask

ghost function Tag(f: Fields): Value
  decreases f
{
  if f.EmptyFields? then Text([])
  else if f.name == KindName() then f.item
  else Tag(f.rest)
}

lemma SignedDocumentRole(x: Fields, y: Fields, a: Domain, b: Domain)
  requires Tag(x) == Text(KindBytes(a)) && Tag(y) == Text(KindBytes(b))
  requires WellFormed(Object(x)) && WellFormed(Object(y))
  requires Serialize(Object(x)) == Serialize(Object(y))
  ensures x == y && a == b
{
  UniqueDocument(Object(x),Object(y),[],[]);
  assert KindBytes(a) == KindBytes(b);
  match a {
    case Approve =>
    case Members =>
    case Invitation =>
    case Ask =>
  }
}

lemma MessageVersions(d: Direct, r: Group, extra: Rows)
  requires LinesOk(DirectRows(d)) && LinesOk(GroupRows(r)) && LinesOk(extra)
  ensures Frame(DirectRows(d)) != Frame(GroupRows(r)+extra)
{
  var x := DirectRows(d);
  var y := GroupRows(r)+extra;
  AppendLines(GroupRows(r),extra);
  LineRoundTrip(x);
  LineRoundTrip(y);
  assert x[0] != y[0];
}

lemma SignedKinds(a: Bytes, b: Bytes, t: Bytes, d: Direct, g: Group, extra: Rows, json: Fields)
  ensures Frame(AddressRows(a,b,t))[0] != Serialize(Object(json))[0]
  ensures Frame(DirectRows(d))[0] != Serialize(Object(json))[0]
  ensures Frame(GroupRows(g)+extra)[0] != Serialize(Object(json))[0]
  ensures Frame(AddressRows(a,b,t)) != Frame(DirectRows(d))+[10]
  ensures Frame(AddressRows(a,b,t)) != Frame(GroupRows(g)+extra)+[10]
{
  var x := AddressRows(a,b,t);
  var y := DirectRows(d);
  var z := GroupRows(g)+extra;
  assert |x| > 0 && |x[0]| > 10 && |y| > 0 && |y[0]| > 10 && |z| > 0 && |z[0]| > 10;
  assert Frame(x)[9] == x[0][9] && Frame(y)[9] == y[0][9] && Frame(z)[9] == z[0][9];
}
