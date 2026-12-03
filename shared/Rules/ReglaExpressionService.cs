using System.Globalization;
using System.Text.RegularExpressions;
using NCalc;

namespace RemTools
{
    public sealed record ReglaExpressionResult(bool IsValid, string Message, object? Value = null);

    /// <summary>
    /// Motor único de reglas REM (API, panel admin y herramientas).
    /// Sintaxis: Hoja[Celda], Hoja[C1+C2+...] (se evalúa entre paréntesis), 'Hoja[Celda]' (como texto),
    /// DEIS = código de 6 dígitos de NOMBRE!C3:H3 como texto, DEIS4 = sus primeros 4 dígitos.
    /// La expresión debe ser VERDADERA cuando la planilla está correcta.
    /// </summary>
    public static class ReglaExpressionService
    {
        // Hoja[...]: la hoja empieza con letra y puede tener letras/dígitos (A11a, A30AR, P12).
        private static readonly Regex RefRegex = new(
            @"(?<![A-Za-z0-9_])([A-Za-z][A-Za-z0-9]*)\[([^\]]*)\]", RegexOptions.Compiled | RegexOptions.CultureInvariant);
        private static readonly Regex CeldaRegex = new(@"(?<![A-Z])[A-Z]{1,3}[0-9]+", RegexOptions.Compiled | RegexOptions.CultureInvariant);
        private static readonly Regex DeisRegex = new(@"(?<![A-Za-z0-9_'])DEIS4?(?![A-Za-z0-9_'])", RegexOptions.Compiled | RegexOptions.CultureInvariant);
        private static readonly string[] CeldasDeis = ["C3", "D3", "E3", "F3", "G3", "H3"];

        /// <summary>Celdas individuales referenciadas, como "Hoja[Celda]".</summary>
        public static IReadOnlyList<string> ExtractReferences(string expression)
        {
            if (string.IsNullOrWhiteSpace(expression)) return [];
            return RefRegex.Matches(expression)
                .SelectMany(m => CeldaRegex.Matches(m.Groups[2].Value).Select(c => $"{m.Groups[1].Value}[{c.Value}]"))
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .OrderBy(r => r, StringComparer.OrdinalIgnoreCase)
                .ToList();
        }

        /// <summary>Reemplaza referencias y DEIS por valores. leer(hoja, celda) devuelve el valor de la celda o null.</summary>
        public static string Sustituir(string expression, Func<string, string, object?> leer)
        {
            var deis = string.Concat(CeldasDeis.Select(c => Convert.ToString(leer("NOMBRE", c), CultureInfo.InvariantCulture)?.Trim()));
            var expr = DeisRegex.Replace(expression, m => m.Value == "DEIS4" ? $"'{(deis.Length >= 4 ? deis[..4] : deis)}'" : $"'{deis}'");

            return RefRegex.Replace(expr, m =>
            {
                var hoja = m.Groups[1].Value;
                var entreComillas = m.Index > 0 && expr[m.Index - 1] == '\'';
                var interior = CeldaRegex.Replace(m.Groups[2].Value, c => Valor(leer(hoja, c.Value), entreComillas));
                return entreComillas ? interior : $"({interior})";
            });
        }

        /// <summary>Evalúa la regla. true = planilla correcta. Lanza excepción si no se puede evaluar.</summary>
        public static bool Cumple(string expression, Func<string, string, object?> leer)
        {
            var valor = new Expression(Sustituir(expression, leer)).Evaluate();
            return valor is bool b ? b : Convert.ToBoolean(valor, CultureInfo.InvariantCulture);
        }

        public static ReglaExpressionResult Validate(string expression)
        {
            if (string.IsNullOrWhiteSpace(expression))
                return new(false, "La expresión está vacía.");
            if (expression.Count(c => c == '[') != expression.Count(c => c == ']'))
                return new(false, "Expresión inválida: corchetes desbalanceados.");
            try
            {
                var value = new Expression(Sustituir(expression, (_, _) => null)).Evaluate();
                return new(true, $"Sintaxis válida. Resultado con planilla vacía: {FormatValue(value)}", value);
            }
            catch (Exception ex)
            {
                return new(false, $"Expresión inválida: {ex.Message}");
            }
        }

        /// <summary>Evalúa con valores de prueba indexados por "Hoja[Celda]" (celdas sin valor = 0).</summary>
        public static ReglaExpressionResult Evaluate(string expression, IReadOnlyDictionary<string, string> values)
        {
            if (string.IsNullOrWhiteSpace(expression))
                return new(false, "La expresión está vacía.");
            try
            {
                var value = new Expression(Sustituir(expression, (h, c) => values.TryGetValue($"{h}[{c}]", out var v) && !string.IsNullOrWhiteSpace(v) ? v.Trim() : null)).Evaluate();
                return new(true, $"Resultado: {FormatValue(value)}", value);
            }
            catch (Exception ex)
            {
                return new(false, $"No se pudo evaluar: {ex.Message}");
            }
        }

        private static string Valor(object? v, bool entreComillas) => v switch
        {
            null => "0",
            string s when s.Length == 0 => entreComillas ? "" : "0",
            string s when s == "#VALUE!" => entreComillas ? "" : "''",
            string s => entreComillas ? s.Replace("'", "", StringComparison.Ordinal) : s,
            IFormattable f => f.ToString(null, CultureInfo.InvariantCulture),
            _ => Valor(v.ToString() ?? "", entreComillas) // ExcelErrorValue (#VALUE!, #DIV/0!...) y otros
        };

        /// <summary>Lector para EPPlus u otros: falla claro si la hoja no existe.</summary>
        public static Func<string, string, object?> Lector(Func<string, Func<string, object?>?> hoja) =>
            (h, c) => (hoja(h) ?? throw new InvalidOperationException($"No existe la hoja '{h}'."))(c);

        private static string FormatValue(object? value) => value switch
        {
            null => "(vacío)",
            bool boolean => boolean ? "VERDADERO" : "FALSO",
            IFormattable formattable => formattable.ToString(null, CultureInfo.InvariantCulture) ?? "",
            _ => value.ToString() ?? ""
        };
    }
}
