using RemTools;
static void Check(bool ok, string what) { if (!ok) throw new Exception("FALLA: " + what); }

var celdas = new Dictionary<string, object?>
{
    ["NOMBRE!C3"] = "1", ["NOMBRE!D3"] = "0", ["NOMBRE!E3"] = "5", ["NOMBRE!F3"] = "3", ["NOMBRE!G3"] = "0", ["NOMBRE!H3"] = "7",
    ["A01!C1"] = 10d, ["P1!B1"] = 3d, ["P1!B2"] = 4d, ["Control!E24"] = "SIN DATOS", ["A11a!B5"] = 2d, ["A01!C9"] = "",
};
var leer = ReglaExpressionService.Lector(h => h is "NOMBRE" or "A01" or "P1" or "Control" or "A11a" ? c => celdas.GetValueOrDefault($"{h}!{c}") : null);
bool Cumple(string e) => ReglaExpressionService.Cumple(e, leer);

Check(Cumple("A01[C1] - P1[B1+B2] == 3"), "grupo se evalúa entre paréntesis");
Check(Cumple("DEIS == '105307' && DEIS4 == '1053'"), "variables DEIS");
Check(Cumple("'NOMBRE[C3]'+'NOMBRE[D3]'+'NOMBRE[E3]'+'NOMBRE[F3]'+'NOMBRE[G3]'+'NOMBRE[H3]' == '105307'"), "concatenación entre comillas");
Check(Cumple("NOMBRE['C3'+'D3'+'E3'+'F3'] == '1053'"), "notación agrupada de NOMBRE");
Check(Cumple("'Control[E24]' == 'SIN DATOS'"), "texto entre comillas");
Check(Cumple("A11a[B5] == 2"), "hoja con letra final");
Check(Cumple("A01[C9] + A01[Z99] == 0"), "vacío y nulo valen 0");
Check(!Cumple("A01[C1] < 5"), "falso dispara");
try { Cumple("X9[A1] == 0"); throw new Exception("hoja inexistente debe fallar"); } catch (InvalidOperationException) { }

Check(ReglaExpressionService.Validate("P1[B77+B78] != 0 && NOMBRE['C3'+'D3'] != '10'").IsValid, "Validate acepta notación agrupada");
Check(!ReglaExpressionService.Validate("A01[C1] ==").IsValid, "Validate rechaza sintaxis inválida");
Check(ReglaExpressionService.ExtractReferences("P1[B1+B2] == A01[C1]").SequenceEqual(["A01[C1]", "P1[B1]", "P1[B2]"]), "referencias por celda");
Check(ReglaExpressionService.Evaluate("P1[B1+B2] == 7", new Dictionary<string, string> { ["P1[B1]"] = "3", ["P1[B2]"] = "4" }).Value is true, "Evaluate con valores de prueba");

Console.WriteLine("ReglaEngine OK");
