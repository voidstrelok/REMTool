using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;
using RemTool.Shared;

#nullable disable

namespace RemTool.Dal.Migrations
{
    /// <summary>
    /// Plantilla base (.xlsm) de cada versión REM, usada al exportar/armar REM. id = id de version_rem.
    /// Se sube en el admin local y viaja a prod con la estructura REM (IngestTables.Structure). Sin entidad EF: SQL directo.
    /// </summary>
    [DbContext(typeof(RemToolDataContext))]
    [Migration("20261126180000_AddPlantillaRem")]
    public partial class AddPlantillaRem : Migration
    {
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql(@"
                CREATE TABLE IF NOT EXISTS ""REMTool"".plantilla_rem (
                    id integer PRIMARY KEY REFERENCES ""REMTool"".version_rem(id) ON DELETE CASCADE,
                    nombre_archivo character varying(255) NOT NULL,
                    archivo bytea NOT NULL,
                    actualizado_en timestamp with time zone NOT NULL DEFAULT now()
                );");
        }

        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.Sql(@"DROP TABLE IF EXISTS ""REMTool"".plantilla_rem;");
        }
    }
}
